import { HttpStatus, Injectable } from "@nestjs/common";

import {
  isBasicEditableFieldType,
  isFieldType,
  type BasicEditableFieldType,
} from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { FieldValueValidator } from "../record-validation/field-value.validator";
import { FormulaMetadataService } from "../formulas/formula-metadata.service";
import type { AdminActionContext } from "../users/users.service";
import type { CreateFieldDto } from "./dto/create-field.dto";
import type {
  FieldOptionResponseDto,
  FieldResponseDto,
} from "./dto/field-response.dto";
import type {
  CreateFieldOptionDto,
  UpdateFieldOptionDto,
} from "./dto/field-option.dto";
import type { UpdateFieldDto } from "./dto/update-field.dto";
import { FieldConfigValidator } from "./field-config.validator";
import { ComputedFieldConfigValidator } from "./computed-field-config.validator";
import { FieldDependencyService } from "./field-dependency.service";
import {
  CONTRACT_OWNER_FIELD_NAME,
  CONTRACT_TABLE_NAME,
  isContractRequiredField,
} from "../business/contract-required-fields";
import {
  FieldsRepository,
  type FieldWithDetails,
  type OptionWithDetails,
} from "./fields.repository";

function hasPrismaCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

const CONTRACT_OWNER_DERIVED_TABLES = new Set(["客户管理表", "合同管理表"]);

@Injectable()
export class FieldsService {
  constructor(
    private readonly repository: FieldsRepository,
    private readonly configValidator: FieldConfigValidator,
    private readonly dependencyService: FieldDependencyService,
    private readonly valueValidator: FieldValueValidator,
    private readonly permissionService: PermissionService,
    private readonly auditWriter: AuditWriter,
    private readonly formulaMetadata: FormulaMetadataService,
    private readonly computedConfig: ComputedFieldConfigValidator,
  ) {}

  async list(
    tableId: string,
    user: AuthUserDto,
    includeDeletedOptions = false,
  ): Promise<FieldResponseDto[]> {
    await this.requireTable(tableId);
    await this.requireRead(user, tableId);
    const fields = await this.repository.listActiveFields(tableId);
    const ownerOptions = fields.some((field) =>
      CONTRACT_OWNER_DERIVED_TABLES.has(field.table.name) && field.name === CONTRACT_OWNER_FIELD_NAME,
    )
      ? (await this.repository.listActiveFieldsByTableName(CONTRACT_TABLE_NAME))
        .find((field) => field.name === CONTRACT_OWNER_FIELD_NAME && field.fieldType === "single_select")?.options
      : undefined;
    const responses = await Promise.all(fields.map((field) =>
      this.toFieldResponse(field, includeDeletedOptions, user),
    ));
    return responses.map((response) =>
      response.name === CONTRACT_OWNER_FIELD_NAME && ownerOptions
        ? { ...response, options: ownerOptions
          .filter((option) => includeDeletedOptions || option.deletedAt === null)
          .map((option) => this.toOptionResponse({ ...option, fieldId: response.id })) }
        : response,
    );
  }

  async create(
    tableId: string,
    input: CreateFieldDto,
    context: AdminActionContext,
  ): Promise<FieldResponseDto> {
    if (!isBasicEditableFieldType(input.fieldType)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FIELD_TYPE_NOT_AVAILABLE",
        "该字段类型在当前阶段不可创建",
        { fieldType: input.fieldType },
      );
    }
    const config = this.configValidator.normalize(input.fieldType, input.config);
    if (input.fieldType === "attachment") {
      this.assertAttachmentFlags(input.required, input.uniqueValue);
    }
    if (this.isComputedType(input.fieldType)) {
      this.assertComputedFlags(input.fieldType, input.required, input.readonly, input.uniqueValue);
    }
    if (input.fieldType === "relation" && input.uniqueValue === true) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_UNIQUE_NOT_SUPPORTED", "关联字段不支持唯一值");
    }
    try {
      return await this.repository.transaction(async (transaction) => {
        await this.requireTable(tableId, transaction);
        if (input.fieldType === "formula") {
          await this.formulaMetadata.validate(tableId, config, undefined, transaction);
        }
        if (input.fieldType === "lookup" || input.fieldType === "rollup") {
          await this.computedConfig.validate(tableId, input.fieldType, config, transaction);
        }
        if (input.fieldType === "relation") {
          const target = await this.repository.findActiveTable(
            (config as { targetTableId: string }).targetTableId,
            transaction,
          );
          if (!target) {
            throw new ApiException(
              HttpStatus.NOT_FOUND,
              "RELATION_TARGET_TABLE_NOT_FOUND",
              "关联目标数据表不存在或已删除",
            );
          }
        }
        const position = await this.repository.nextFieldPosition(tableId, transaction);
        const created = await this.repository.createField(
          {
            tableId,
            name: input.name,
            fieldType: input.fieldType,
            position,
            required: this.isComputedType(input.fieldType) ? false : input.required ?? false,
            readonly: this.isComputedType(input.fieldType) ? true : input.readonly ?? false,
            uniqueValue: this.isComputedType(input.fieldType) ? false : input.uniqueValue ?? false,
            config,
          },
          transaction,
        );
        const field = await this.requireField(created.id, transaction);
        await this.auditWriter.write(
          {
            action: "CREATE",
            actorUserId: context.actorUserId,
            afterData: this.auditField(field),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "data_field",
              eventType: "FIELD_CREATED",
              fieldId: field.id,
              tableId,
            },
            tableId,
          },
          transaction,
        );
        return this.toFieldResponse(field);
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.fieldNameExists();
      throw error;
    }
  }

  async update(
    fieldId: string,
    input: UpdateFieldDto,
    context: AdminActionContext,
  ): Promise<FieldResponseDto> {
    try {
      return await this.repository.transaction(async (transaction) => {
        const existing = await this.requireField(fieldId, transaction);
        const fieldType = input.fieldType === undefined
          ? this.requireBasicType(existing.fieldType)
          : this.requireBasicType(input.fieldType);
        const typeChanged = fieldType !== existing.fieldType;
        if (typeChanged) {
          await this.assertTypeChangeAllowed(existing, transaction);
        }
        if (typeChanged && input.config === undefined) {
          throw new ApiException(
            HttpStatus.BAD_REQUEST,
            "FIELD_TYPE_CHANGE_CONFIG_REQUIRED",
            "修改字段类型时必须同时提供字段配置",
          );
        }
        const nextRequired = typeChanged
          ? (this.isComputedType(fieldType) || fieldType === "attachment"
            ? false
            : input.required ?? existing.required)
          : input.required;
        const nextReadonly = typeChanged
          ? (this.isComputedType(fieldType) ? true : input.readonly ?? existing.readonly)
          : input.readonly;
        const nextUniqueValue = typeChanged
          ? (this.isComputedType(fieldType) || fieldType === "attachment"
            ? false
            : input.uniqueValue ?? existing.uniqueValue)
          : input.uniqueValue;
        if (this.isComputedType(fieldType)) {
          this.assertComputedFlags(fieldType, nextRequired, nextReadonly, nextUniqueValue);
        }
        if (fieldType === "relation" && nextUniqueValue === true) {
          throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_UNIQUE_NOT_SUPPORTED", "关联字段不支持唯一值");
        }
        const normalizedConfig =
          input.config === undefined
            ? undefined
            : this.configValidator.normalize(fieldType, input.config);
        if (
          !typeChanged &&
          fieldType === "relation" &&
          normalizedConfig !== undefined &&
          !this.sameRelationConfig(existing.config, normalizedConfig)
        ) {
          throw new ApiException(HttpStatus.BAD_REQUEST, "RELATION_CONFIG_IMMUTABLE", "关联字段配置创建后不可修改");
        }
        if (fieldType === "formula" && normalizedConfig !== undefined) {
          const formula = await this.formulaMetadata.validate(
            existing.tableId,
            normalizedConfig,
            typeChanged ? undefined : existing.id,
            transaction,
          );
          if (typeChanged && formula.dependencies.includes(existing.id)) {
            throw new ApiException(
              HttpStatus.BAD_REQUEST,
              "FORMULA_SELF_REFERENCE",
              "公式不能引用自身",
              { fieldId: existing.id },
            );
          }
          await this.computedConfig.assertFormulaResultCompatible(
            { ...existing, fieldType, config: normalizedConfig },
            normalizedConfig,
            transaction,
          );
        }
        if (
          (fieldType === "lookup" || fieldType === "rollup") &&
          normalizedConfig !== undefined
        ) {
          await this.computedConfig.validate(
            existing.tableId,
            fieldType,
            normalizedConfig,
            transaction,
          );
        }
        if (fieldType === "attachment") {
          this.assertAttachmentFlags(nextRequired, nextUniqueValue);
          if (!typeChanged && normalizedConfig !== undefined) {
            await this.validateAttachmentConfigCompatibility(existing, normalizedConfig, transaction);
          }
        }
        if (!typeChanged) {
          await this.validateMetadataCompatibility(
            existing,
            input,
            normalizedConfig,
            transaction,
          );
        }
        await this.repository.updateField(
          fieldId,
          {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(typeChanged ? { fieldType } : {}),
            ...(nextRequired !== undefined ? { required: nextRequired } : {}),
            ...(nextReadonly !== undefined ? { readonly: nextReadonly } : {}),
            ...(nextUniqueValue !== undefined
              ? { uniqueValue: nextUniqueValue }
              : {}),
            ...(normalizedConfig !== undefined ? { config: normalizedConfig } : {}),
          },
          transaction,
        );
        const updated = await this.requireField(fieldId, transaction);
        await this.auditWriter.write(
          {
            action: "UPDATE",
            actorUserId: context.actorUserId,
            beforeData: this.auditField(existing),
            afterData: this.auditField(updated),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "data_field",
              eventType: "FIELD_UPDATED",
              fieldId,
              tableId: updated.tableId,
            },
            tableId: updated.tableId,
          },
          transaction,
        );
        return this.toFieldResponse(updated);
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.fieldNameExists();
      throw error;
    }
  }

  async remove(
    fieldId: string,
    context: AdminActionContext,
  ): Promise<{ success: true }> {
    await this.repository.transaction(async (transaction) => {
      const field = await this.requireField(fieldId, transaction);
      const dependencies = await this.dependencyService.getDependencies(
        field,
        transaction,
      );
      if (dependencies.types.includes("primary_field")) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "CANNOT_DELETE_PRIMARY_FIELD",
          "主字段不能删除，请先设置其他主字段",
          {
            dependencies: dependencies.types,
            viewIds: dependencies.viewIds,
            formulaFieldIds: dependencies.formulaFieldIds,
            computedFieldIds: dependencies.computedFieldIds,
            sourceTableIds: dependencies.sourceTableIds,
            relationFieldIds: dependencies.relationFieldIds,
          },
        );
      }
      if (dependencies.types.length > 0) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          "FIELD_IN_USE",
          "字段正在被其他结构使用",
          {
            dependencies: dependencies.types,
            viewIds: dependencies.viewIds,
            formulaFieldIds: dependencies.formulaFieldIds,
            computedFieldIds: dependencies.computedFieldIds,
            sourceTableIds: dependencies.sourceTableIds,
            relationFieldIds: dependencies.relationFieldIds,
          },
        );
      }
      const deletedAt = new Date();
      await this.repository.pruneViewLayoutReferences(
        field.tableId,
        fieldId,
        transaction,
      );
      await this.repository.softDeleteActiveOptions(
        fieldId,
        deletedAt,
        transaction,
      );
      await this.repository.updateField(fieldId, { deletedAt }, transaction);
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: this.auditField(field),
          afterData: { id: fieldId, deleted: true },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "data_field",
            eventType: "FIELD_DELETED",
            fieldId,
            tableId: field.tableId,
          },
          tableId: field.tableId,
        },
        transaction,
      );
    });
    return { success: true };
  }

  async reorder(
    tableId: string,
    fieldIds: string[],
    context: AdminActionContext,
  ): Promise<FieldResponseDto[]> {
    return this.repository.transaction(async (transaction) => {
      await this.requireTable(tableId, transaction);
      const fields = await this.repository.listActiveFields(tableId, transaction);
      this.validateCompleteOrder(
        fieldIds,
        fields.map((field) => field.id),
        "字段",
      );
      const beforeOrder = fields.map((field) => field.id);
      await this.repository.updateFieldPositions(fieldIds, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { fieldIds: beforeOrder },
          afterData: { fieldIds },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "data_field",
            eventType: "FIELDS_REORDERED",
            tableId,
            beforeOrder,
            afterOrder: fieldIds,
          },
          tableId,
        },
        transaction,
      );
      return Promise.all((await this.repository.listActiveFields(tableId, transaction)).map(
        (field) => this.toFieldResponse(field),
      ));
    });
  }

  async listOptions(
    fieldId: string,
    user: AuthUserDto,
  ): Promise<FieldOptionResponseDto[]> {
    const field = await this.requireField(fieldId);
    this.requireSelectType(field.fieldType);
    await this.requireRead(user, field.tableId);
    const authority = await this.resolveOptionAuthority(field);
    return (await this.repository.listActiveOptions(authority.id)).map((option) =>
      this.toOptionResponse({ ...option, fieldId: field.id }),
    );
  }

  async createOption(
    fieldId: string,
    input: CreateFieldOptionDto,
    context: AdminActionContext,
  ): Promise<FieldOptionResponseDto> {
    this.validateColor(input.color);
    try {
      return await this.repository.transaction(async (transaction) => {
        const field = await this.requireField(fieldId, transaction);
        this.requireSelectType(field.fieldType);
        const authority = await this.resolveOptionAuthority(field, transaction);
        const position = await this.repository.nextOptionPosition(
          authority.id,
          transaction,
        );
        const option = await this.repository.createOption(
          {
            fieldId: authority.id,
            label: input.label,
            color: input.color ?? null,
            position,
          },
          transaction,
        );
        await this.auditWriter.write(
          {
            action: "CREATE",
            actorUserId: context.actorUserId,
            afterData: this.auditOption(option),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "field_option",
              eventType: "FIELD_OPTION_CREATED",
              optionId: option.id,
              fieldId: authority.id,
              tableId: authority.tableId,
            },
            tableId: authority.tableId,
          },
          transaction,
        );
        return this.toOptionResponse({ ...option, fieldId: field.id });
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.optionLabelExists();
      throw error;
    }
  }

  async updateOption(
    optionId: string,
    input: UpdateFieldOptionDto,
    context: AdminActionContext,
  ): Promise<FieldOptionResponseDto> {
    this.validateColor(input.color);
    try {
      return await this.repository.transaction(async (transaction) => {
        const existing = await this.requireOption(optionId, transaction);
        this.requireSelectType(existing.field.fieldType);
        const updated = await this.repository.updateOption(
          optionId,
          {
            ...(input.label !== undefined ? { label: input.label } : {}),
            ...(input.color !== undefined ? { color: input.color } : {}),
          },
          transaction,
        );
        await this.auditWriter.write(
          {
            action: "UPDATE",
            actorUserId: context.actorUserId,
            beforeData: this.auditOption(existing),
            afterData: this.auditOption(updated),
            ipAddress: context.ipAddress,
            metadata: {
              entityType: "field_option",
              eventType: "FIELD_OPTION_UPDATED",
              optionId,
              fieldId: existing.fieldId,
              tableId: existing.field.table.id,
            },
            tableId: existing.field.table.id,
          },
          transaction,
        );
        return this.toOptionResponse(updated);
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.optionLabelExists();
      throw error;
    }
  }

  async removeOption(
    optionId: string,
    context: AdminActionContext,
  ): Promise<{ success: true }> {
    await this.repository.transaction(async (transaction) => {
      const option = await this.requireOption(optionId, transaction);
      this.requireSelectType(option.field.fieldType);
      await this.repository.updateOption(
        optionId,
        { deletedAt: new Date() },
        transaction,
      );
      await this.auditWriter.write(
        {
          action: "DELETE",
          actorUserId: context.actorUserId,
          beforeData: this.auditOption(option),
          afterData: { id: optionId, deleted: true },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "field_option",
            eventType: "FIELD_OPTION_DELETED",
            optionId,
            fieldId: option.fieldId,
            tableId: option.field.table.id,
          },
          tableId: option.field.table.id,
        },
        transaction,
      );
    });
    return { success: true };
  }

  async reorderOptions(
    fieldId: string,
    optionIds: string[],
    context: AdminActionContext,
  ): Promise<FieldOptionResponseDto[]> {
    return this.repository.transaction(async (transaction) => {
      const field = await this.requireField(fieldId, transaction);
      this.requireSelectType(field.fieldType);
      const authority = await this.resolveOptionAuthority(field, transaction);
      const options = await this.repository.listActiveOptions(authority.id, transaction);
      this.validateCompleteOrder(
        optionIds,
        options.map((option) => option.id),
        "选项",
      );
      const beforeOrder = options.map((option) => option.id);
      await this.repository.updateOptionPositions(optionIds, transaction);
      await this.auditWriter.write(
        {
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: { optionIds: beforeOrder },
          afterData: { optionIds },
          ipAddress: context.ipAddress,
          metadata: {
            entityType: "field_option",
            eventType: "FIELD_OPTIONS_REORDERED",
            fieldId: authority.id,
            tableId: authority.tableId,
            beforeOrder,
            afterOrder: optionIds,
          },
          tableId: authority.tableId,
        },
        transaction,
      );
      return (await this.repository.listActiveOptions(authority.id, transaction)).map(
        (option) => this.toOptionResponse({ ...option, fieldId: field.id }),
      );
    });
  }

  private async requireTable(
    tableId: string,
    transaction?: Prisma.TransactionClient,
  ) {
    const table = await this.repository.findActiveTable(tableId, transaction);
    if (!table) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "TABLE_NOT_FOUND",
        "数据表不存在或已删除",
      );
    }
    return table;
  }

  private async requireField(
    fieldId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<FieldWithDetails> {
    const field = await this.repository.findActiveField(fieldId, transaction);
    if (!field) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "FIELD_NOT_FOUND",
        "字段不存在或已删除",
      );
    }
    return field;
  }

  private async requireOption(
    optionId: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<OptionWithDetails> {
    const option = await this.repository.findActiveOption(optionId, transaction);
    if (!option) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "FIELD_OPTION_NOT_FOUND",
        "字段选项不存在或已删除",
      );
    }
    return option;
  }

  private async resolveOptionAuthority(
    field: FieldWithDetails,
    transaction?: Prisma.TransactionClient,
  ): Promise<FieldWithDetails> {
    if (
      field.name !== CONTRACT_OWNER_FIELD_NAME ||
      !CONTRACT_OWNER_DERIVED_TABLES.has(field.table.name)
    ) {
      return field;
    }
    const source = (await this.repository.listActiveFieldsByTableName(CONTRACT_TABLE_NAME, transaction))
      .find((candidate) => candidate.name === CONTRACT_OWNER_FIELD_NAME && candidate.fieldType === "single_select");
    if (!source) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        "BUSINESS_CONFIGURATION_INVALID",
        "合同负责人字段配置不完整",
      );
    }
    return source;
  }

  private async requireRead(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissionService.requireView(user.id, tableId);
  }

  private requireBasicType(fieldType: string): BasicEditableFieldType {
    if (!isBasicEditableFieldType(fieldType)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FIELD_TYPE_NOT_AVAILABLE",
        "该字段类型在当前阶段不可配置",
        { fieldType },
      );
    }
    return fieldType;
  }

  private requireSelectType(fieldType: string): void {
    if (fieldType !== "single_select" && fieldType !== "multi_select") {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "FIELD_TYPE_HAS_NO_OPTIONS",
        "该字段类型不支持选项",
      );
    }
  }

  private async assertTypeChangeAllowed(
    field: FieldWithDetails,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    if (isContractRequiredField(field.table.name, field.name)) {
      throw this.typeChangeConflict(field, { businessField: true });
    }
    const dependencies = await this.dependencyService.getDependencies(field, transaction);
    const records = await this.repository.listActiveRecordData(field.tableId, transaction);
    const recordsWithValues = records.filter((record) => {
      const data = this.recordData(record.data);
      return Object.prototype.hasOwnProperty.call(data, field.id) &&
        !this.valueValidator.isBlank(field.fieldType, data[field.id]);
    });
    const [relationCount, attachmentCount] = await Promise.all([
      this.repository.countActiveRelationsForField(field.id, transaction),
      this.repository.countActiveAttachmentsForField(field.id, transaction),
    ]);
    const activeOptionCount = field.options.filter((option) => option.deletedAt === null).length;
    if (
      dependencies.types.length > 0 ||
      recordsWithValues.length > 0 ||
      relationCount > 0 ||
      attachmentCount > 0 ||
      activeOptionCount > 0
    ) {
      throw this.typeChangeConflict(field, {
        dependencies: dependencies.types,
        recordCount: recordsWithValues.length,
        relationCount,
        attachmentCount,
        optionCount: activeOptionCount,
      });
    }
  }

  private typeChangeConflict(
    field: FieldWithDetails,
    details: Record<string, unknown>,
  ): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "FIELD_TYPE_CHANGE_CONFLICT",
      "字段类型已被业务数据或结构使用，不能修改",
      { fieldId: field.id, fieldName: field.name, ...details },
    );
  }

  private validateColor(color: string | null | undefined): void {
    if (color !== undefined && color !== null && !/^[a-zA-Z0-9_-]{1,30}$/.test(color)) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_FIELD_OPTION_COLOR",
        "选项颜色只能包含字母、数字、下划线和连字符",
      );
    }
  }

  private sameRelationConfig(
    existing: Prisma.JsonValue,
    proposed: Record<string, string | number | boolean>,
  ): boolean {
    if (typeof existing !== "object" || existing === null || Array.isArray(existing)) return false;
    const config = existing as Record<string, unknown>;
    return config.targetTableId === proposed.targetTableId && config.multiple === proposed.multiple;
  }

  private assertComputedFlags(
    fieldType: "formula" | "lookup" | "rollup",
    required: boolean | undefined,
    readonly: boolean | undefined,
    uniqueValue: boolean | undefined,
  ): void {
    if (required === true) {
      throw new ApiException(HttpStatus.BAD_REQUEST, this.computedConfigCode(fieldType), "计算字段不能设置为必填");
    }
    if (readonly === false) {
      throw new ApiException(HttpStatus.BAD_REQUEST, this.computedConfigCode(fieldType), "计算字段必须为只读");
    }
    if (uniqueValue === true) {
      throw new ApiException(HttpStatus.BAD_REQUEST, this.computedConfigCode(fieldType), "计算字段不能设置唯一值");
    }
  }

  private assertAttachmentFlags(
    required: boolean | undefined,
    uniqueValue: boolean | undefined,
  ): void {
    if (required === true) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_ATTACHMENT_CONFIG",
        "附件字段暂不支持必填",
      );
    }
    if (uniqueValue === true) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_ATTACHMENT_CONFIG",
        "附件字段不支持唯一值",
      );
    }
  }

  private async validateAttachmentConfigCompatibility(
    existing: FieldWithDetails,
    normalizedConfig: Record<string, string | number | boolean>,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    const current = this.attachmentConfig(existing.config);
    const proposed = this.attachmentConfig(normalizedConfig);
    if (proposed.multiple && proposed.maxFiles >= current.maxFiles) return;
    const affectedRecordsCount = await this.repository.countAttachmentConstraintViolations(
      existing.id,
      proposed.maxFiles,
      transaction,
    );
    if (affectedRecordsCount > 0) {
      throw this.constraintConflict("config", affectedRecordsCount);
    }
  }

  private attachmentConfig(input: unknown): { multiple: boolean; maxFiles: number } {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_ATTACHMENT_CONFIG", "附件字段配置不合法");
    }
    const config = input as Record<string, unknown>;
    return {
      multiple: config.multiple === true,
      maxFiles: typeof config.maxFiles === "number" ? config.maxFiles : 10,
    };
  }

  private isComputedType(fieldType: string): fieldType is "formula" | "lookup" | "rollup" {
    return fieldType === "formula" || fieldType === "lookup" || fieldType === "rollup";
  }

  private computedConfigCode(fieldType: "formula" | "lookup" | "rollup"): string {
    return fieldType === "formula"
      ? "INVALID_FORMULA_CONFIG"
      : fieldType === "lookup"
        ? "INVALID_LOOKUP_CONFIG"
        : "INVALID_ROLLUP_CONFIG";
  }

  private validateCompleteOrder(
    inputIds: string[],
    activeIds: string[],
    label: string,
  ): void {
    const input = new Set(inputIds);
    const active = new Set(activeIds);
    if (
      input.size !== inputIds.length ||
      inputIds.length !== activeIds.length ||
      inputIds.some((id) => !active.has(id))
    ) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_REORDER_PAYLOAD",
        `${label}排序列表必须完整且不能包含重复、未知、跨字段或已删除项`,
      );
    }
  }

  private async validateMetadataCompatibility(
    existing: FieldWithDetails,
    input: UpdateFieldDto,
    normalizedConfig: Record<string, string | number | boolean> | undefined,
    transaction: Prisma.TransactionClient,
  ): Promise<void> {
    if (this.isComputedType(existing.fieldType)) return;
    const checksRequired = input.required === true && !existing.required;
    const checksUnique = input.uniqueValue === true && !existing.uniqueValue;
    const checksConfig = normalizedConfig !== undefined;
    if (!checksRequired && !checksUnique && !checksConfig) return;

    const records = await this.repository.listActiveRecordData(
      existing.tableId,
      transaction,
    );
    if (records.length === 0) return;

    if (checksRequired) {
      if (existing.fieldType === "relation") {
        const affectedRecordsCount = await this.repository.countMissingRelationValues(existing.id, existing.tableId, transaction);
        if (affectedRecordsCount > 0) throw this.constraintConflict("required", affectedRecordsCount);
      }
      if (existing.fieldType !== "relation") {
        const affectedRecordsCount = records.filter((record) => {
          const data = this.recordData(record.data);
          return (
            !Object.prototype.hasOwnProperty.call(data, existing.id) ||
            this.valueValidator.isBlank(existing.fieldType, data[existing.id])
          );
        }).length;
        if (affectedRecordsCount > 0) {
          throw this.constraintConflict("required", affectedRecordsCount);
        }
      }
    }

    const options = await this.repository.listAllOptions(existing.id, transaction);
    const proposed = {
      ...existing,
      required: input.required ?? existing.required,
      readonly: input.readonly ?? existing.readonly,
      config: normalizedConfig ?? existing.config,
      options,
    };
    const normalizedValues: Array<{ recordId: string; value: unknown }> = [];
    let incompatibleCount = 0;
    for (const record of records) {
      const data = this.recordData(record.data);
      const value = data[existing.id];
      if (
        !Object.prototype.hasOwnProperty.call(data, existing.id) ||
        this.valueValidator.isBlank(existing.fieldType, value)
      ) {
        continue;
      }
      try {
        const normalized = this.valueValidator.normalize(proposed, value, {
          allowExistingDeletedOptionIds: this.optionIds(value),
          enforceReadonly: false,
          enforceRequired: false,
        });
        if (!normalized.blank) {
          normalizedValues.push({ recordId: record.id, value: normalized.value });
        }
      } catch {
        incompatibleCount += 1;
      }
    }
    if (checksConfig && incompatibleCount > 0) {
      throw this.constraintConflict("config", incompatibleCount);
    }
    if (checksUnique) {
      if (incompatibleCount > 0) {
        throw this.constraintConflict("uniqueValue", incompatibleCount);
      }
      const counts = new Map<string, number>();
      for (const entry of normalizedValues) {
        const key = JSON.stringify(entry.value);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const affectedRecordsCount = [...counts.values()]
        .filter((count) => count > 1)
        .reduce((total, count) => total + count, 0);
      if (affectedRecordsCount > 0) {
        throw this.constraintConflict("uniqueValue", affectedRecordsCount);
      }
    }
  }

  private recordData(input: Prisma.JsonValue): Record<string, unknown> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
    return input as Record<string, unknown>;
  }

  private optionIds(value: unknown): ReadonlySet<string> {
    if (typeof value === "string") return new Set([value]);
    if (Array.isArray(value)) {
      return new Set(value.filter((item): item is string => typeof item === "string"));
    }
    return new Set();
  }

  private constraintConflict(
    constraint: "required" | "uniqueValue" | "config",
    affectedRecordsCount: number,
  ): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "FIELD_CONSTRAINT_CONFLICT",
      "字段元数据与现有 Record 数据不兼容",
      { constraint, affectedRecordsCount },
    );
  }

  private async toFieldResponse(
    field: FieldWithDetails,
    includeDeletedOptions = false,
    user?: AuthUserDto,
  ): Promise<FieldResponseDto> {
    if (!isFieldType(field.fieldType)) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_FIELD_TYPE",
        "字段类型数据不合法",
      );
    }
    if (
      typeof field.config !== "object" ||
      field.config === null ||
      Array.isArray(field.config)
    ) {
      throw new ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "INVALID_FIELD_CONFIG",
        "字段配置数据不合法",
      );
    }
    const computedMeta = await this.computedConfig.describe(field, user);
    const exposeConfig = computedMeta?.accessible !== false;
    return {
      id: field.id,
      tableId: field.tableId,
      name: field.name,
      fieldType: field.fieldType,
      position: field.position,
      required: field.required || isContractRequiredField(field.table.name, field.name),
      readonly: field.readonly,
      uniqueValue: field.uniqueValue,
      config: exposeConfig ? field.config as Record<string, unknown> : {},
      ...(computedMeta ? { computedMeta } : {}),
      isPrimary: field.table.primaryFieldId === field.id,
      options: field.options
        .filter((option) => includeDeletedOptions || option.deletedAt === null)
        .map((option) => this.toOptionResponse(option)),
      createdAt: field.createdAt,
      updatedAt: field.updatedAt,
    };
  }

  private toOptionResponse(
    option: Pick<
      OptionWithDetails,
      "id" | "fieldId" | "label" | "color" | "position" | "createdAt" | "deletedAt"
    >,
  ): FieldOptionResponseDto {
    return {
      id: option.id,
      fieldId: option.fieldId,
      label: option.label,
      color: option.color,
      position: option.position,
      createdAt: option.createdAt,
      isDeleted: option.deletedAt !== null,
      deletedAt: option.deletedAt,
    };
  }

  private auditField(field: FieldWithDetails) {
    return {
      id: field.id,
      tableId: field.tableId,
      name: field.name,
      fieldType: field.fieldType,
      position: field.position,
      required: field.required,
      readonly: field.readonly,
      uniqueValue: field.uniqueValue,
      config: field.config,
      isPrimary: field.table.primaryFieldId === field.id,
    };
  }

  private auditOption(
    option: Pick<
      OptionWithDetails,
      "id" | "fieldId" | "label" | "color" | "position"
    >,
  ) {
    return {
      id: option.id,
      fieldId: option.fieldId,
      label: option.label,
      color: option.color,
      position: option.position,
    };
  }

  private fieldNameExists(): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "FIELD_NAME_ALREADY_EXISTS",
      "字段名称已存在",
    );
  }

  private optionLabelExists(): ApiException {
    return new ApiException(
      HttpStatus.CONFLICT,
      "FIELD_OPTION_ALREADY_EXISTS",
      "字段选项名称已存在",
    );
  }
}
