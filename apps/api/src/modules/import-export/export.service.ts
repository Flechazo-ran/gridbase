import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { HttpStatus, Injectable } from "@nestjs/common";
import { format } from "@fast-csv/format";
import ExcelJS from "exceljs";

import type {
  ExportFormat,
  JsonValue,
  RecordQueryRequest,
  TableRecordDto,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import type { RecordField } from "../records/records.repository";
import { RecordsService } from "../records/records.service";
import type { AdminActionContext } from "../users/users.service";
import { QueryRecordsDto } from "../views/dto/view.dto";
import { RecordQueryService } from "../views/record-query.service";
import { ViewsRepository, type ViewWithDefinition } from "../views/views.repository";
import type { ExportTableDto } from "./dto/import-export.dto";
import { EXPORT_PAGE_SIZE, MAX_EXPORT_ROWS } from "./import-export.constants";
import { ImportExportRepository } from "./import-export.repository";
import type { ExportArtifact } from "./import-export.types";
import { isContractRequiredField } from "../business/contract-required-fields";

interface ExportPlan {
  fields: RecordField[];
  query: Omit<RecordQueryRequest, "limit" | "offset">;
  view: ViewWithDefinition | null;
}

export function sanitizeCsvCellForSpreadsheet(value: string): string {
  return /^[ \t\r]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

@Injectable()
export class ExportService {
  private readonly tempDirectory = process.env.EXPORT_TMP_DIR?.trim()
    ? path.resolve(process.env.EXPORT_TMP_DIR)
    : path.resolve(__dirname, "../../../../../storage/tmp/exports");

  constructor(
    private readonly repository: ImportExportRepository,
    private readonly permissions: PermissionService,
    private readonly views: ViewsRepository,
    private readonly queryService: RecordQueryService,
    private readonly recordsService: RecordsService,
    private readonly auditWriter: AuditWriter,
  ) {}

  async create(
    tableId: string,
    input: ExportTableDto,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<ExportArtifact> {
    const table = await this.repository.findActiveTable(tableId);
    if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    if (!user.isAdmin) await this.permissions.requireManage(user.id, tableId);
    const plan = await this.plan(tableId, input, user);
    await this.assertDerivedFieldAccess(plan.fields, user);
    const first = await this.queryService.queryPage(
      tableId,
      this.pageInput(plan.query, 0),
      user,
    );
    if (first.total > MAX_EXPORT_ROWS) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "EXPORT_ROW_LIMIT_EXCEEDED",
        `导出记录数不能超过 ${MAX_EXPORT_ROWS}，请增加筛选条件`,
        { total: first.total, limit: MAX_EXPORT_ROWS },
      );
    }

    await mkdir(this.tempDirectory, { recursive: true, mode: 0o700 });
    const outputPath = path.join(this.tempDirectory, `${randomUUID()}.${input.format}`);
    try {
      if (input.format === "csv") {
        await this.writeCsv(outputPath, tableId, plan, first, user);
      } else {
        await this.writeXlsx(outputPath, tableId, plan, first, user);
      }
      await this.auditWriter.write({
        action: "EXPORT",
        actorUserId: user.id,
        tableId,
        ipAddress: context.ipAddress,
        metadata: {
          entityType: "export",
          eventType: "TABLE_EXPORTED",
          tableName: table.name,
          viewId: plan.view?.id ?? null,
          format: input.format,
          scope: input.scope,
          rowCount: first.total,
          fieldIds: plan.fields.map((field) => field.id),
        },
      });
      return {
        path: outputPath,
        filename: this.filename(table.name, plan.view?.name, input.format),
        contentType: input.format === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv; charset=utf-8",
        rowCount: first.total,
      };
    } catch (exportError) {
      await unlink(outputPath).catch(() => undefined);
      throw exportError;
    }
  }

  async createTemplate(
    tableId: string,
    user: AuthUserDto,
    context: AdminActionContext,
  ): Promise<ExportArtifact> {
    const table = await this.repository.findActiveTable(tableId);
    if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    if (!user.isAdmin) await this.permissions.requireEdit(user.id, tableId);
    const fields = await this.repository.listActiveFields(tableId);
    await mkdir(this.tempDirectory, { recursive: true, mode: 0o700 });
    const outputPath = path.join(this.tempDirectory, `${randomUUID()}.xlsx`);
    try {
      const workbook = new ExcelJS.Workbook();
      const dataSheet = workbook.addWorksheet("数据填写");
      const header = dataSheet.addRow(fields.map((field) => field.name));
      header.font = { bold: true };
      header.commit();
      dataSheet.views = [{ state: "frozen", ySplit: 1 }];
      dataSheet.autoFilter = { from: "A1", to: `${columnName(fields.length)}1` };

      const instructions = workbook.addWorksheet("字段说明");
      instructions.addRow(["字段名称", "字段类型", "是否必填", "是否允许导入", "说明"]).font = { bold: true };
      for (const field of fields) {
        instructions.addRow([
          field.name,
          fieldTypeLabel(field.fieldType),
          (field.required || isContractRequiredField(table.name, field.name)) ? "是" : "否",
          this.isTemplateWritable(field) ? "是" : "否",
          this.fieldDescription(field),
        ]);
      }
      instructions.columns = [
        { width: 24 }, { width: 16 }, { width: 12 }, { width: 14 }, { width: 48 },
      ];
      instructions.views = [{ state: "frozen", ySplit: 1 }];
      await workbook.xlsx.writeFile(outputPath);
      await this.auditWriter.write({
        action: "CREATE",
        actorUserId: user.id,
        tableId,
        ipAddress: context.ipAddress,
        metadata: { entityType: "export", eventType: "IMPORT_TEMPLATE_DOWNLOADED", tableName: table.name },
      });
      return {
        path: outputPath,
        filename: `${this.safeTemplateName(table.name)}_导入模板.xlsx`,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        rowCount: 0,
      };
    } catch (error) {
      await unlink(outputPath).catch(() => undefined);
      throw error;
    }
  }

  stream(artifact: ExportArtifact) {
    return createReadStream(artifact.path);
  }

  async remove(artifact: ExportArtifact): Promise<void> {
    await unlink(artifact.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }

  private async plan(tableId: string, input: ExportTableDto, user: AuthUserDto): Promise<ExportPlan> {
    const allFields = await this.repository.listActiveFields(tableId);
    let view: ViewWithDefinition | null = null;
    if (input.viewId) {
      view = await this.views.findActive(input.viewId);
      if (!view || view.tableId !== tableId) {
        throw new ApiException(HttpStatus.NOT_FOUND, "VIEW_NOT_FOUND", "View 不存在、已删除或不属于该数据表");
      }
    }
    if (input.scope === "current_view" && !view && !input.query) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "EXPORT_QUERY_INVALID",
        "导出当前视图必须提供 viewId 或当前查询条件",
      );
    }
    if (input.scope === "table" && (input.viewId || input.query)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "EXPORT_QUERY_INVALID", "全部记录导出不接受 View 查询条件");
    }
    const query = input.scope === "table"
      ? {}
      : input.query ? this.queryFromUnknown(input.query) : this.queryFromView(view!);
    await this.queryService.validateDefinition(tableId, query, allFields, user);
    const fields = input.fieldIds
      ? this.explicitFields(input.fieldIds, allFields)
      : input.scope === "current_view" && view
        ? this.visibleViewFields(view, allFields)
        : allFields;
    return { fields, query, view };
  }

  private explicitFields(fieldIds: string[], fields: RecordField[]): RecordField[] {
    if (fieldIds.length === 0 || new Set(fieldIds).size !== fieldIds.length) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "EXPORT_FIELDS_INVALID", "导出字段不能为空或重复");
    }
    const byId = new Map(fields.map((field) => [field.id, field]));
    const selected = fieldIds.map((fieldId) => byId.get(fieldId));
    if (selected.some((field) => !field)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "EXPORT_FIELDS_INVALID", "导出字段不存在、已删除或不属于数据表");
    }
    return selected as RecordField[];
  }

  private visibleViewFields(view: ViewWithDefinition, fields: RecordField[]): RecordField[] {
    const config = this.object(view.config);
    const hidden = new Set(Array.isArray(config.hiddenFieldIds)
      ? config.hiddenFieldIds.filter((id): id is string => typeof id === "string")
      : []);
    const byId = new Map(fields.map((field) => [field.id, field]));
    const orderedIds = Array.isArray(config.fieldOrder)
      ? config.fieldOrder.filter((id): id is string => typeof id === "string")
      : [];
    const ordered = orderedIds.flatMap((id) => byId.get(id) ? [byId.get(id)!] : []);
    const used = new Set(ordered.map((field) => field.id));
    return [...ordered, ...fields.filter((field) => !used.has(field.id))]
      .filter((field) => !hidden.has(field.id));
  }

  private queryFromView(view: ViewWithDefinition): Omit<RecordQueryRequest, "limit" | "offset"> {
    const config = this.object(view.config);
    return {
      filterConjunction: config.filterConjunction === "any" ? "any" : "all",
      filters: view.filters.map((filter) => ({
        fieldId: filter.fieldId,
        operator: filter.operator as never,
        ...(filter.value === null ? {} : { value: filter.value as JsonValue }),
      })),
      sorts: view.sorts.map((sort) => ({ fieldId: sort.fieldId, direction: sort.direction as "asc" | "desc" })),
      groups: view.groups.map((group) => ({ fieldId: group.fieldId, direction: group.direction as "asc" | "desc" })),
    };
  }

  private queryFromUnknown(input: Record<string, unknown>): Omit<RecordQueryRequest, "limit" | "offset"> {
    const allowed = new Set(["search", "filterConjunction", "filters", "sorts", "groups"]);
    if (Object.keys(input).some((key) => !allowed.has(key))) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "EXPORT_QUERY_INVALID", "导出查询包含未知配置");
    }
    if (input.search !== undefined && (typeof input.search !== "string" || input.search.length > 200)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "EXPORT_QUERY_INVALID", "导出搜索条件不合法");
    }
    return {
      ...(typeof input.search === "string" ? { search: input.search } : {}),
      ...(input.filterConjunction !== undefined ? { filterConjunction: input.filterConjunction as never } : {}),
      ...(Array.isArray(input.filters) ? { filters: input.filters as never[] } : {}),
      ...(Array.isArray(input.sorts) ? { sorts: input.sorts as never[] } : {}),
      ...(Array.isArray(input.groups) ? { groups: input.groups as never[] } : {}),
    };
  }

  private async assertDerivedFieldAccess(fields: RecordField[], user: AuthUserDto): Promise<void> {
    if (user.isAdmin) return;
    const allFieldsById = new Map<string, RecordField>();
    for (const field of fields) allFieldsById.set(field.id, field);
    const tableFieldCache = new Map<string, RecordField[]>();
    for (const field of fields) {
      let relationField: RecordField | undefined;
      if (field.fieldType === "relation") {
        relationField = field;
      } else if (field.fieldType === "lookup" || field.fieldType === "rollup") {
        const relationFieldId = this.object(field.config).relationFieldId;
        if (typeof relationFieldId === "string") {
          relationField = allFieldsById.get(relationFieldId);
          if (!relationField) {
            let tableFields = tableFieldCache.get(field.tableId);
            if (!tableFields) {
              tableFields = await this.repository.listActiveFields(field.tableId);
              tableFieldCache.set(field.tableId, tableFields);
            }
            relationField = tableFields.find((candidate) => candidate.id === relationFieldId);
          }
        }
      }
      if (!relationField) continue;
      const targetTableId = this.object(relationField.config).targetTableId;
      if (typeof targetTableId === "string" && !(await this.permissions.canViewTable(user.id, targetTableId))) {
        throw new ApiException(
          HttpStatus.FORBIDDEN,
          "EXPORT_FIELD_FORBIDDEN",
          "导出字段依赖无权访问的数据表",
          { fieldId: field.id, fieldName: field.name },
        );
      }
    }
  }

  private async writeCsv(
    outputPath: string,
    tableId: string,
    plan: ExportPlan,
    first: Awaited<ReturnType<RecordQueryService["queryPage"]>>,
    user: AuthUserDto,
  ): Promise<void> {
    const output = createWriteStream(outputPath, { mode: 0o600, flags: "wx" });
    const csv = format({ headers: false, rowDelimiter: "\r\n", writeBOM: true, includeEndRowDelimiter: true });
    csv.pipe(output);
    const done = Promise.race([
      once(output, "finish"),
      once(output, "error").then(([streamError]) => Promise.reject(streamError)),
      once(csv, "error").then(([streamError]) => Promise.reject(streamError)),
    ]);
    await this.writeCsvRow(csv, plan.fields.map((field) => sanitizeCsvCellForSpreadsheet(field.name)));
    await this.writePages(tableId, plan, first, user, async (records) => {
      for (const record of records) {
        const row = plan.fields.map((field) => {
          const value = this.exportValue(record, field);
          return typeof value === "string" ? sanitizeCsvCellForSpreadsheet(value) : value;
        });
        await this.writeCsvRow(csv, row);
      }
    });
    csv.end();
    await done;
  }

  private async writeXlsx(
    outputPath: string,
    tableId: string,
    plan: ExportPlan,
    first: Awaited<ReturnType<RecordQueryService["queryPage"]>>,
    user: AuthUserDto,
  ): Promise<void> {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: outputPath,
      useSharedStrings: false,
      useStyles: true,
    });
    const worksheet = workbook.addWorksheet("数据");
    const header = worksheet.addRow(plan.fields.map((field) => field.name));
    header.font = { bold: true };
    header.commit();
    await this.writePages(tableId, plan, first, user, async (records) => {
      for (const record of records) {
        worksheet.addRow(plan.fields.map((field) => {
          const value = this.exportValue(record, field);
          return typeof value === "string" ? String(value) : value;
        })).commit();
      }
    });
    worksheet.commit();
    await workbook.commit();
  }

  private async writePages(
    tableId: string,
    plan: ExportPlan,
    first: Awaited<ReturnType<RecordQueryService["queryPage"]>>,
    user: AuthUserDto,
    write: (records: TableRecordDto[]) => Promise<void>,
  ): Promise<void> {
    let offset = 0;
    let page = first;
    while (offset < first.total) {
      if (offset > 0) {
        page = await this.queryService.queryPage(tableId, this.pageInput(plan.query, offset), user);
      }
      const materialized = await this.recordsService.toResponses(page.items, page.fields, user);
      await write(materialized as unknown as TableRecordDto[]);
      if (page.items.length === 0) break;
      offset += page.items.length;
    }
  }

  private pageInput(query: Omit<RecordQueryRequest, "limit" | "offset">, offset: number): QueryRecordsDto {
    return Object.assign(new QueryRecordsDto(), query, { limit: EXPORT_PAGE_SIZE, offset });
  }

  private exportValue(record: TableRecordDto, field: RecordField): string | number | boolean {
    if (record.formulaErrors?.[field.id] || record.computedErrors?.[field.id]) return "#ERROR!";
    if (field.fieldType === "relation") {
      return record.relationDisplay?.[field.id]?.values.map((value) => value.label).join("; ") ?? "";
    }
    const value = record.data[field.id];
    if (value === null || value === undefined) return "";
    if (field.fieldType === "attachment" && Array.isArray(value)) {
      return value.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
        const name = (entry as Record<string, unknown>).name;
        return typeof name === "string" ? [name] : [];
      }).join("; ");
    }
    if (field.fieldType === "single_select" && typeof value === "string") {
      return field.options.find((option) => option.id === value)?.label ?? "";
    }
    if (field.fieldType === "multi_select" && Array.isArray(value)) {
      const byId = new Map(field.options.map((option) => [option.id, option.label]));
      return value.flatMap((id) => typeof id === "string" && byId.has(id) ? [byId.get(id)!] : []).join("; ");
    }
    if (Array.isArray(value)) return value.map((entry) => this.scalar(entry)).join("; ");
    return this.scalar(value);
  }

  private scalar(value: JsonValue): string | number | boolean {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
    if (value === null) return "";
    return JSON.stringify(value);
  }

  private writeCsvRow(stream: ReturnType<typeof format>, row: Array<string | number | boolean>): Promise<void> {
    if (stream.write(row)) return Promise.resolve();
    return once(stream, "drain").then(() => undefined);
  }

  private filename(tableName: string, viewName: string | undefined, formatValue: ExportFormat): string {
    const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
    const label = viewName ?? "全部记录";
    const safe = `${tableName}_${label}_${timestamp}`
      .replace(/[\\/:*?"<>|]/g, "_")
      .split("")
      .map((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || code === 0x7f ? "_" : character;
      })
      .join("")
      .replace(/\.+$/g, "")
      .slice(0, 180) || "export";
    return `${safe}.${formatValue}`;
  }

  private object(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }

  private isTemplateWritable(field: RecordField): boolean {
    return !field.readonly && ["text", "long_text", "number", "currency", "date", "checkbox", "single_select", "multi_select", "relation"].includes(field.fieldType);
  }

  private fieldDescription(field: RecordField): string {
    if (!this.isTemplateWritable(field)) return "系统自动计算或系统生成字段，导入时将自动忽略";
    if (field.fieldType === "relation") return "填写关联记录的名称，系统将匹配关联表";
    if (field.fieldType === "currency") return "单位：元";
    if (field.fieldType === "single_select" || field.fieldType === "multi_select") return "填写已有选项名称";
    return "";
  }

  private safeTemplateName(tableName: string): string {
    const safe = tableName
      .replace(/[\\/:*?"<>|]/g, "_")
      .split("")
      .map((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || code === 0x7f ? "_" : character;
      })
      .join("")
      .replace(/\.+$/g, "")
      .slice(0, 120);
    return safe || "数据表";
  }
}

function columnName(index: number): string {
  let value = Math.max(1, index);
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function fieldTypeLabel(fieldType: string): string {
  return ({
    text: "文本", long_text: "多行文本", number: "数字", currency: "金额", date: "日期",
    checkbox: "复选框", single_select: "单选", multi_select: "多选", relation: "关联字段",
    formula: "计算字段", lookup: "查找字段", rollup: "汇总字段", attachment: "附件",
  } as Record<string, string>)[fieldType] ?? fieldType;
}
