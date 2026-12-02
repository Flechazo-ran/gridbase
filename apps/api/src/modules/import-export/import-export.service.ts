import { createHash, randomUUID } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";

import type {
  ImportCommitResult,
  ImportSessionPreview,
  ImportValidationError,
  ImportValidationResult,
  JsonValue,
  RecordData,
} from "@internal-multitable/shared";

import { ApiException, type ApiErrorBody } from "../../common/api.exception";
import { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { FieldValueValidator } from "../record-validation/field-value.validator";
import { RecordDisplayService } from "../relations/record-display.service";
import type { AdminActionContext } from "../users/users.service";
import type {
  CommitImportDto,
  PreviewImportDto,
  ValidateImportDto,
} from "./dto/import-export.dto";
import { ImportExportRepository, type ImportExportClient } from "./import-export.repository";
import { ImportFileParser } from "./import-file-parser";
import { ImportSessionService } from "./import-session.service";
import type {
  ImportResolutionContext,
  ImportSession,
  NormalizedImportRow,
  ParsedImportCell,
  ParsedImportFile,
  ParsedImportSheet,
  RelationLabelIndex,
  UploadedImportFile,
} from "./import-export.types";
import { ImportValueParser } from "./import-value-parser";
import { StandardManagementService } from "../business/standard-management/standard-management.service";
import {
  contractRequiredMessage,
  isContractRequiredField,
} from "../business/contract-required-fields";

interface ValidationWork {
  result: ImportValidationResult;
  rows: NormalizedImportRow[];
  schemaFingerprint: string;
}

function normalized(value: string): string {
  return value.trim().toLowerCase();
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

@Injectable()
export class ImportExportService {
  constructor(
    private readonly repository: ImportExportRepository,
    private readonly sessions: ImportSessionService,
    private readonly fileParser: ImportFileParser,
    private readonly valueParser: ImportValueParser,
    private readonly validator: FieldValueValidator,
    private readonly permissions: PermissionService,
    private readonly display: RecordDisplayService,
    private readonly auditWriter: AuditWriter,
    private readonly standardManagement: StandardManagementService,
  ) {}

  async preview(
    tableId: string,
    file: UploadedImportFile,
    input: PreviewImportDto,
    user: AuthUserDto,
  ): Promise<ImportSessionPreview> {
    await this.requireTable(tableId);
    await this.standardManagement.assertMutableTable(tableId);
    await this.requireEdit(user, tableId);
    const session = await this.sessions.create(file, user.id, tableId);
    try {
      const parsed = await this.fileParser.parse(session, file.buffer, input);
      const fields = await this.repository.listActiveFields(tableId);
      return this.toPreview(session, parsed, fields, input.sheetName);
    } catch (parseError) {
      await this.sessions.remove(session.id);
      throw parseError;
    }
  }

  async validate(
    tableId: string,
    importSessionId: string,
    input: ValidateImportDto,
    user: AuthUserDto,
  ): Promise<ImportValidationResult> {
    await this.requireTable(tableId);
    await this.standardManagement.assertMutableTable(tableId);
    await this.requireEdit(user, tableId);
    const session = await this.sessions.get(importSessionId, user.id, tableId);
    const parsed = await this.fileParser.parse(session, await this.sessions.read(session), input);
    const work = await this.validateParsed(session, parsed, input, user);
    this.sessions.rememberValidation(session, work.result.validationHash);
    return work.result;
  }

  async commit(
    tableId: string,
    importSessionId: string,
    input: CommitImportDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<ImportCommitResult> {
    await this.requireTable(tableId);
    await this.standardManagement.assertMutableTable(tableId);
    await this.requireEdit(user, tableId);
    const session = await this.sessions.get(importSessionId, user.id, tableId);
    if (!session.lastValidationHash || session.lastValidationHash !== input.validationHash) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        "IMPORT_VALIDATION_STALE",
        "导入配置已变化，请重新校验",
      );
    }
    const parsed = await this.fileParser.parse(session, await this.sessions.read(session), input);
    let result: ImportCommitResult;
    try {
      result = await this.repository.transaction(async (transaction) => {
        const table = await this.repository.findActiveTable(tableId, transaction);
        if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
        if (!(await this.repository.assertEdit(user.id, tableId, transaction))) {
          throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "需要数据表 edit 权限");
        }
        const work = await this.validateParsed(session, parsed, input, user, transaction, true);
        if (!work.result.canCommit || work.result.validationHash !== input.validationHash) {
          if (work.result.errorCount > 0) {
            const uniqueConflict = work.result.errors.some((error) => error.code === "UNIQUE_FIELD_CONFLICT");
            throw new ApiException(
              HttpStatus.CONFLICT,
              uniqueConflict ? "IMPORT_COMMIT_CONFLICT" : "IMPORT_VALIDATION_FAILED",
              uniqueConflict
                ? "提交期间检测到唯一值冲突，数据库没有写入任何记录"
                : "导入数据在提交前校验失败，数据库没有写入任何记录",
              { errorCount: work.result.errorCount, errors: work.result.errors },
            );
          }
          throw new ApiException(
            HttpStatus.CONFLICT,
            "IMPORT_VALIDATION_STALE",
            "数据表结构或导入配置已变化，请重新校验",
          );
        }

        const records = work.rows.map((row) => ({
          id: randomUUID(),
          tableId,
          data: row.data,
          actorUserId: user.id,
          row,
        }));
        await this.repository.createRecords(records, transaction);
        const relationRows = records.flatMap((record) => record.row.relations.flatMap((relation) =>
          relation.targetIds.map((targetRecordId, position) => ({
            sourceRecordId: record.id,
            sourceFieldId: relation.field.id,
            targetRecordId,
            position,
          })),
        ));
        await this.repository.createRelations(relationRows, transaction);
        await this.repository.createRecordAudits(records.map((record) => ({
          actorUserId: user.id,
          tableId,
          recordId: record.id,
          data: record.data,
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "record",
            eventType: "RECORD_CREATED",
            source: "import",
            importSessionId: session.id,
            format: session.fileType,
            originalFilename: session.originalFilename,
          },
        })), transaction);
        await this.auditWriter.write({
          action: "CREATE",
          actorUserId: user.id,
          tableId,
          ipAddress: context.ipAddress,
          afterData: { createdCount: records.length },
          metadata: {
            entityType: "import",
            eventType: "IMPORT_COMMITTED",
            importSessionId: session.id,
            format: session.fileType,
            originalFilename: session.originalFilename,
            rowCount: work.result.dataRows,
            createdCount: records.length,
            tableName: table.name,
          },
        }, transaction);
        return { importSessionId: session.id, createdCount: records.length };
      });
    } catch (commitError) {
      if (
        commitError instanceof Prisma.PrismaClientKnownRequestError
        && (commitError.code === "P2034" || commitError.code === "P2002")
      ) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "IMPORT_COMMIT_CONFLICT",
          "提交期间发生并发数据冲突，数据库没有写入任何记录",
        );
      }
      throw commitError;
    }
    await this.sessions.remove(session.id);
    return result;
  }

  async cancel(tableId: string, importSessionId: string, user: AuthUserDto): Promise<{ success: true }> {
    await this.requireTable(tableId);
    await this.requireEdit(user, tableId);
    await this.sessions.cancel(importSessionId, user.id, tableId);
    return { success: true };
  }

  private async validateParsed(
    session: ImportSession,
    parsed: ParsedImportFile,
    input: ValidateImportDto,
    user: AuthUserDto,
    client?: ImportExportClient,
    lockUnique = false,
  ): Promise<ValidationWork> {
    const sheet = this.selectSheet(parsed, input.sheetName);
    if (input.headerRow < 1 || input.headerRow > 100 || input.headerRow > sheet.rowCount) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "IMPORT_HEADER_ROW_INVALID", "Header Row 不合法");
    }
    if (sheet.rowCount - input.headerRow > 10_000) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "IMPORT_ROW_LIMIT_EXCEEDED", "导入数据行不能超过 10000");
    }
    const fields = await this.repository.listActiveFields(session.tableId, client);
    const table = await this.repository.findActiveTable(session.tableId, client);
    if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    const fieldById = new Map(fields.map((field) => [field.id, field]));
    this.validateMappings(input, sheet, fieldById);
    const mappedFieldIds = new Set(input.mappings.map((mapping) => mapping.targetFieldId));
    const errors: ImportValidationError[] = [];
    let errorCount = 0;
    const errorRows = new Set<number>();
    const pushError = (entry: ImportValidationError): void => {
      errorCount += 1;
      if (entry.rowNumber > 0) errorRows.add(entry.rowNumber);
      if (errors.length < 200) errors.push(entry);
    };
    for (const field of fields.filter((candidate) =>
      (candidate.required || isContractRequiredField(table.name, candidate.name)) && this.isWritable(candidate),
    )) {
      if (!mappedFieldIds.has(field.id)) {
        pushError({
          rowNumber: 0,
          sourceColumnIndex: null,
          header: null,
          targetFieldId: field.id,
          targetFieldName: field.name,
          code: "REQUIRED_FIELD_MISSING",
          message: `必填字段“${field.name}”没有映射来源列`,
        });
      }
    }

    const relationContext = await this.buildResolutionContext(fields, input, user, client);
    const headerCells = sheet.rows[input.headerRow - 1] ?? [];
    const headers = headerCells.map((cell) => this.previewValue(cell));
    for (const [sourceColumnIndex, cell] of headerCells.entries()) {
      if (cell.formula || cell.merged || cell.error) {
        pushError({
          rowNumber: input.headerRow,
          sourceColumnIndex,
          header: String(headers[sourceColumnIndex] ?? ""),
          targetFieldId: null,
          targetFieldName: null,
          code: cell.formula
            ? "IMPORT_FORMULA_CELL_NOT_SUPPORTED"
            : cell.merged ? "IMPORT_MERGED_CELL_NOT_SUPPORTED" : "IMPORT_CELL_ERROR",
          message: "Header 包含不支持的 Excel 单元格",
        });
      }
    }

    const rows: NormalizedImportRow[] = [];
    let blankRows = 0;
    const uniqueSeen = new Map<string, Map<string, number>>();
    for (let rowIndex = input.headerRow; rowIndex < sheet.rowCount; rowIndex += 1) {
      const rowNumber = rowIndex + 1;
      const rawRow = sheet.rows[rowIndex] ?? [];
      const mappedSources = new Set(input.mappings.map((mapping) => mapping.sourceColumnIndex));
      for (const [sourceColumnIndex, cell] of rawRow.entries()) {
        if (mappedSources.has(sourceColumnIndex) || (!cell.formula && !cell.merged && !cell.error)) continue;
        pushError({
          rowNumber,
          sourceColumnIndex,
          header: String(headers[sourceColumnIndex] ?? ""),
          targetFieldId: null,
          targetFieldName: null,
          code: cell.formula
            ? "IMPORT_FORMULA_CELL_NOT_SUPPORTED"
            : cell.merged ? "IMPORT_MERGED_CELL_NOT_SUPPORTED" : "IMPORT_CELL_ERROR",
          message: cell.formula
            ? "不支持导入 Excel 公式单元格"
            : cell.merged ? "不支持导入合并单元格" : "Excel 错误单元格不能导入",
        });
      }
      const mappedCells = input.mappings.map((mapping) => rawRow[mapping.sourceColumnIndex] ?? {
        value: null, formula: false, merged: false, error: false,
      });
      if (mappedCells.every((cell) => this.blankCell(cell))) {
        blankRows += 1;
        continue;
      }
      const beforeErrors = errorCount;
      const data: RecordData = {};
      const relations: NormalizedImportRow["relations"] = [];
      for (const mapping of input.mappings) {
        const field = fieldById.get(mapping.targetFieldId)!;
        const cell = rawRow[mapping.sourceColumnIndex] ?? {
          value: null, formula: false, merged: false, error: false,
        };
        try {
          const parsedValue = this.valueParser.parse(field, cell, relationContext);
          const value = this.validator.normalize(field, parsedValue, {
            enforceReadonly: true,
            enforceRequired: !isContractRequiredField(table.name, field.name),
          });
          if (value.blank && isContractRequiredField(table.name, field.name)) {
            throw new ApiException(
              HttpStatus.BAD_REQUEST,
              "REQUIRED_FIELD_MISSING",
              contractRequiredMessage(field.name),
              { fieldId: field.id, fieldName: field.name },
            );
          }
          if (value.blank) continue;
          if (field.fieldType === "relation") {
            relations.push({
              field,
              targetIds: Array.isArray(value.value) ? value.value as string[] : [value.value as string],
            });
          } else {
            data[field.id] = value.value;
          }
        } catch (fieldError) {
          const apiError = this.errorBody(fieldError);
          pushError({
            rowNumber,
            sourceColumnIndex: mapping.sourceColumnIndex,
            header: String(headers[mapping.sourceColumnIndex] ?? ""),
            targetFieldId: field.id,
            targetFieldName: field.name,
            code: apiError.code,
            message: apiError.message,
          });
        }
      }
      if (beforeErrors === errorCount) {
        for (const field of fields.filter((candidate) => candidate.uniqueValue && candidate.fieldType !== "relation")) {
          const value = data[field.id];
          if (value === undefined || value === null) continue;
          const key = canonical(value);
          const byValue = uniqueSeen.get(field.id) ?? new Map<string, number>();
          const prior = byValue.get(key);
          if (prior !== undefined) {
            pushError({
              rowNumber,
              sourceColumnIndex: input.mappings.find((mapping) => mapping.targetFieldId === field.id)?.sourceColumnIndex ?? null,
              header: field.name,
              targetFieldId: field.id,
              targetFieldName: field.name,
              code: "UNIQUE_FIELD_CONFLICT",
              message: `字段“${field.name}”与第 ${prior} 行重复`,
            });
          } else {
            byValue.set(key, rowNumber);
            uniqueSeen.set(field.id, byValue);
          }
        }
      }
      if (beforeErrors === errorCount) {
        rows.push({
          rowNumber,
          data: this.standardManagement.applyContractCalculations(table.name, fields, data),
          relations,
        });
      }
    }

    const uniqueFields = fields.filter((field) => field.uniqueValue && field.fieldType !== "relation");
    if (lockUnique && client && "record" in client) {
      await this.repository.acquireUniqueLocks(
        session.tableId,
        uniqueFields.map((field) => field.id),
        client as Prisma.TransactionClient,
      );
    }
    if (uniqueFields.length > 0) {
      const existing = await this.repository.listActiveRecordData(session.tableId, client);
      const existingByField = new Map(uniqueFields.map((field) => [
        field.id,
        new Set(existing.flatMap((record) => {
          const data = this.recordData(record.data);
          const value = data[field.id];
          return value === undefined || value === null ? [] : [canonical(value)];
        })),
      ]));
      for (const row of rows) {
        for (const field of uniqueFields) {
          const value = row.data[field.id];
          if (value === undefined || value === null) continue;
          if (existingByField.get(field.id)?.has(canonical(value))) {
            pushError({
              rowNumber: row.rowNumber,
              sourceColumnIndex: input.mappings.find((mapping) => mapping.targetFieldId === field.id)?.sourceColumnIndex ?? null,
              header: field.name,
              targetFieldId: field.id,
              targetFieldName: field.name,
              code: "UNIQUE_FIELD_CONFLICT",
              message: `字段“${field.name}”的值已存在`,
            });
          }
        }
      }
    }

    const schemaFingerprint = this.schemaFingerprint(table.name, fields);
    const validationHash = errorCount === 0
      ? this.validationHash(session, input, parsed, schemaFingerprint)
      : null;
    const dataRows = Math.max(0, sheet.rowCount - input.headerRow - blankRows);
    return {
      rows: errorCount === 0 ? rows : [],
      schemaFingerprint,
      result: {
        rowCount: Math.max(0, sheet.rowCount - input.headerRow),
        blankRows,
        dataRows,
        validRows: Math.max(0, dataRows - errorRows.size),
        errorRows: errorRows.size,
        errorCount,
        warningsCount: 0,
        canCommit: errorCount === 0,
        sampleNormalizedRows: rows.slice(0, 10).map((row) => row.data),
        errors,
        errorsTruncated: errorCount > 200,
        validationHash,
      },
    };
  }

  private async buildResolutionContext(
    fields: Awaited<ReturnType<ImportExportRepository["listActiveFields"]>>,
    input: ValidateImportDto,
    user: AuthUserDto,
    client?: ImportExportClient,
  ): Promise<ImportResolutionContext> {
    const mapped = new Set(input.mappings.map((mapping) => mapping.targetFieldId));
    const optionsByField = new Map<string, Map<string, string>>();
    for (const field of fields.filter((candidate) => mapped.has(candidate.id) && (candidate.fieldType === "single_select" || candidate.fieldType === "multi_select"))) {
      optionsByField.set(field.id, new Map(field.options
        .filter((option) => option.deletedAt === null)
        .map((option) => [normalized(option.label), option.id])));
    }
    const relationFields = fields.filter((field) => mapped.has(field.id) && field.fieldType === "relation");
    const tableSnapshots = new Map<string, { index: RelationLabelIndex }>();
    const relationsByField = new Map<string, RelationLabelIndex>();
    for (const field of relationFields) {
      const config = this.config(field);
      const targetTableId = config.targetTableId;
      if (typeof targetTableId !== "string") {
        throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_CONFIG_INVALID", "关联字段配置不合法");
      }
      const canView = client
        ? await this.repository.canView(user.id, targetTableId, client)
        : user.isAdmin || await this.permissions.canViewTable(user.id, targetTableId);
      if (!canView) {
        throw new ApiException(
          HttpStatus.FORBIDDEN,
          "RELATION_TARGET_FORBIDDEN",
          "无权访问关联目标数据表",
          { fieldId: field.id },
        );
      }
      let snapshot = tableSnapshots.get(targetTableId);
      if (!snapshot) {
        const [table, targetFields, records] = await Promise.all([
          this.repository.findActiveTable(targetTableId, client),
          this.repository.listActiveFields(targetTableId, client),
          this.repository.listActiveRecordData(targetTableId, client),
        ]);
        if (!table) {
          throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_TARGET_NOT_FOUND", "关联目标数据表不存在或已删除");
        }
        const byNormalizedLabel = new Map<string, string[]>();
        for (const record of records) {
          const label = this.display.resolve(
            record.id,
            this.recordData(record.data),
            table.primaryFieldId,
            targetFields,
          );
          const key = normalized(label);
          byNormalizedLabel.set(key, [...(byNormalizedLabel.get(key) ?? []), record.id]);
        }
        snapshot = { index: { byNormalizedLabel } };
        tableSnapshots.set(targetTableId, snapshot);
      }
      relationsByField.set(field.id, snapshot.index);
    }
    return { optionsByField, relationsByField };
  }

  private validateMappings(
    input: ValidateImportDto,
    sheet: ParsedImportSheet,
    fields: Map<string, Awaited<ReturnType<ImportExportRepository["listActiveFields"]>>[number]>,
  ): void {
    const sourceIds = input.mappings.map((mapping) => mapping.sourceColumnIndex);
    const targetIds = input.mappings.map((mapping) => mapping.targetFieldId);
    if (input.mappings.length === 0 || new Set(sourceIds).size !== sourceIds.length || new Set(targetIds).size !== targetIds.length) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "IMPORT_MAPPING_INVALID", "来源列和目标字段不能重复映射");
    }
    for (const mapping of input.mappings) {
      if (mapping.sourceColumnIndex < 0 || mapping.sourceColumnIndex >= sheet.columnCount) {
        throw new ApiException(HttpStatus.BAD_REQUEST, "IMPORT_MAPPING_INVALID", "映射的来源列不存在");
      }
      const field = fields.get(mapping.targetFieldId);
      if (!field || !this.isWritable(field)) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          "IMPORT_FIELD_NOT_WRITABLE",
          "目标字段不存在、只读或属于计算字段",
          { fieldId: mapping.targetFieldId },
        );
      }
    }
  }

  private isWritable(field: { fieldType: string; readonly: boolean }): boolean {
    return !field.readonly && [
      "text", "long_text", "number", "currency", "date", "checkbox",
      "single_select", "multi_select", "relation",
    ].includes(field.fieldType);
  }

  private toPreview(
    session: ImportSession,
    parsed: ParsedImportFile,
    fields: Awaited<ReturnType<ImportExportRepository["listActiveFields"]>>,
    requestedSheet?: string,
  ): ImportSessionPreview {
    const sheet = this.selectSheet(parsed, requestedSheet);
    const suggestedHeaderRow = Math.max(1, sheet.rows.findIndex((row) =>
      row.some((cell) => !this.blankCell(cell)),
    ) + 1);
    const header = sheet.rows[suggestedHeaderRow - 1] ?? [];
    const writableByName = new Map(fields
      .filter((field) => this.isWritable(field))
      .map((field) => [normalized(field.name), field]));
    const usedTargets = new Set<string>();
    const mappingSuggestions = header.flatMap((cell, sourceColumnIndex) => {
      const label = String(this.previewValue(cell) ?? "");
      const field = writableByName.get(normalized(label));
      if (!field || usedTargets.has(field.id)) return [];
      usedTargets.add(field.id);
      return [{ sourceColumnIndex, header: label, targetFieldId: field.id }];
    });
    return {
      importSessionId: session.id,
      file: {
        originalFilename: session.originalFilename,
        fileType: session.fileType,
        size: session.size,
        sha256: session.sha256,
      },
      sheets: parsed.sheets.map((candidate) => ({
        name: candidate.name,
        rowCount: candidate.rowCount,
        columnCount: candidate.columnCount,
        state: candidate.state,
      })),
      selectedSheet: sheet.name,
      suggestedHeaderRow,
      detectedEncoding: parsed.detectedEncoding,
      detectedDelimiter: parsed.detectedDelimiter,
      previewRows: sheet.rows.slice(0, 100).map((row) => row.map((cell) => this.previewValue(cell))),
      mappingSuggestions,
      expiresAt: session.expiresAt.toISOString(),
    };
  }

  private selectSheet(parsed: ParsedImportFile, requested?: string): ParsedImportSheet {
    const sheet = requested
      ? parsed.sheets.find((candidate) => candidate.name === requested)
      : parsed.sheets[0];
    if (!sheet) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "IMPORT_SHEET_NOT_FOUND", "指定工作表不存在");
    }
    return sheet;
  }

  private previewValue(cell: ParsedImportCell): string | number | boolean | null {
    if (cell.formula) return "[Formula]";
    if (cell.error) return "[Error]";
    if (cell.value instanceof Date) return cell.value.toISOString();
    return cell.value;
  }

  private blankCell(cell: ParsedImportCell): boolean {
    return !cell.formula
      && !cell.error
      && (cell.value === null || (typeof cell.value === "string" && cell.value.trim() === ""));
  }

  private schemaFingerprint(
    tableName: string,
    fields: Awaited<ReturnType<ImportExportRepository["listActiveFields"]>>,
  ): string {
    return createHash("sha256").update(canonical(fields.map((field) => ({
      id: field.id,
      name: field.name,
      fieldType: field.fieldType,
      required: field.required || isContractRequiredField(tableName, field.name),
      readonly: field.readonly,
      uniqueValue: field.uniqueValue,
      config: field.config,
      options: field.options.map((option) => ({
        id: option.id,
        label: option.label,
        position: option.position,
        deletedAt: option.deletedAt?.toISOString() ?? null,
      })),
      updatedAt: field.updatedAt.toISOString(),
    })))).digest("hex");
  }

  private validationHash(
    session: ImportSession,
    input: ValidateImportDto,
    parsed: ParsedImportFile,
    schemaFingerprint: string,
  ): string {
    return createHash("sha256").update(canonical({
      sessionId: session.id,
      fileSha256: session.sha256,
      tableId: session.tableId,
      userId: session.ownerUserId,
      fileType: parsed.fileType,
      sheetName: input.sheetName ?? parsed.sheets[0]?.name,
      headerRow: input.headerRow,
      encoding: input.encoding ?? "auto",
      delimiter: input.delimiter ?? "auto",
      mappings: [...input.mappings].sort((left, right) => left.sourceColumnIndex - right.sourceColumnIndex),
      schemaFingerprint,
    })).digest("hex");
  }

  private errorBody(errorValue: unknown): ApiErrorBody {
    if (errorValue instanceof ApiException) return errorValue.getResponse() as ApiErrorBody;
    return { code: "FIELD_VALIDATION_ERROR", message: "字段值不合法", details: {} };
  }

  private recordData(value: Prisma.JsonValue): RecordData {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value as Record<string, JsonValue>
      : {};
  }

  private config(field: { config: Prisma.JsonValue }): Record<string, unknown> {
    return typeof field.config === "object" && field.config !== null && !Array.isArray(field.config)
      ? field.config as Record<string, unknown>
      : {};
  }

  private async requireTable(tableId: string): Promise<void> {
    if (!(await this.repository.findActiveTable(tableId))) {
      throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    }
  }

  private async requireEdit(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissions.requireEdit(user.id, tableId);
  }
}
