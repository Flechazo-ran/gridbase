import { HttpStatus, Inject, Injectable } from "@nestjs/common";

import { buildManifest, CUSTOMER_CONTRACT_STANDARD, contractFields, formulaConfig, participantFields, paymentStatusFormula, type BusinessFieldSpec, type BusinessViewSpec } from "@internal-multitable/business-configs-customer-contract-standard";
import { ApiException } from "../../../common/api.exception";
import { PrismaService } from "../../../database/prisma.service";
import type { AuthUserDto } from "../../auth/auth.types";
import { FieldsService } from "../../fields/fields.service";
import { TablesService } from "../../tables/tables.service";
import { ViewsService } from "../../views/views.service";
import type { AdminActionContext } from "../../users/users.service";

export interface BusinessFieldResolution {
  id: string;
  key: string;
  name: string;
  fieldType: string;
  config: Record<string, unknown>;
}

export interface BusinessTableResolution {
  id: string;
  name: string;
  fields: Record<string, BusinessFieldResolution>;
  views: Record<string, { id: string; name: string }>;
}

export interface BusinessConfigurationResolution {
  contracts: BusinessTableResolution;
  participants: BusinessTableResolution;
}

export interface BusinessConfigurationStatus {
  key: string;
  status: "PASS" | "FAIL";
  differences: string[];
  resolution: BusinessConfigurationResolution | null;
}

const adminUser = (id: string): AuthUserDto => ({
  id,
  username: "business-config",
  displayName: "业务配置",
  isAdmin: true,
  mustChangePassword: false,
});

@Injectable()
export class CustomerContractStandardConfigService {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(TablesService)
    private readonly tables: TablesService,
    @Inject(FieldsService)
    private readonly fields: FieldsService,
    @Inject(ViewsService)
    private readonly views: ViewsService,
  ) {}

  async apply(actorUserId: string, ipAddress: string | null = null): Promise<BusinessConfigurationStatus> {
    const context: AdminActionContext = { actorUserId, ipAddress };
    const user = adminUser(actorUserId);
    const existingTargetTables = await this.prisma.dataTable.count({ where: { name: { in: Object.values(CUSTOMER_CONTRACT_STANDARD.tables) }, deletedAt: null } });
    let approvedContactRevision = false;
    if (existingTargetTables > 0) {
      const current = await this.verify();
      if (current.status === "PASS") return current;
      approvedContactRevision = this.isApprovedContactRevision(current.differences);
      if (!approvedContactRevision) throw this.conflict("已有同名业务对象但配置不兼容", { differences: current.differences });
    }
    const existingForbidden = await this.prisma.dataTable.findFirst({ where: { name: "标准库", deletedAt: null }, select: { id: true } });
    if (existingForbidden) throw this.conflict("标准库不属于 Business configuration Target Schema", { tableId: existingForbidden.id });

    const contractsTable = await this.ensureTable(CUSTOMER_CONTRACT_STANDARD.tables.contracts, context);
    const participantsTable = await this.ensureTable(CUSTOMER_CONTRACT_STANDARD.tables.participants, context);
    const contractResolution = await this.ensureFields(contractsTable.id, contractFields, undefined, context);

    // Formula fields reference the IDs created above, so update/create them only after base fields exist.
    await this.ensureFormulaFields(contractsTable.id, contractResolution, context);
    await this.ensureFields(participantsTable.id, participantFields, contractsTable.id, context, contractResolution);
    const resolved = await this.resolve();
    if (!resolved.resolution) throw this.conflict("业务字段创建后配置仍不完整");
    await this.ensureViews(resolved.resolution, context, user, approvedContactRevision);
    return this.verifyResolved(await this.resolve());
  }

  async verify(): Promise<BusinessConfigurationStatus> {
    return this.verifyResolved(await this.resolve());
  }

  async requireVerified(): Promise<BusinessConfigurationResolution> {
    const status = await this.verify();
    if (status.status !== "PASS" || !status.resolution) {
      throw new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_INVALID", "客户合同与标准参编业务配置不完整", { differences: status.differences });
    }
    return status.resolution;
  }

  private async ensureTable(name: string, context: AdminActionContext) {
    const found = await this.prisma.dataTable.findMany({ where: { name, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    if (found.length > 1) throw this.conflict(`业务表名称重复：${name}`, { tableIds: found.map((table) => table.id) });
    if (found[0]) return found[0];
    return this.tables.create({ name, description: CUSTOMER_CONTRACT_STANDARD.displayName }, context);
  }

  private async ensureFields(
    tableId: string,
    specs: BusinessFieldSpec[],
    targetTableId: string | undefined,
    context: AdminActionContext,
    dependencyFields?: Record<string, BusinessFieldResolution>,
  ): Promise<Record<string, BusinessFieldResolution>> {
    const active = await this.prisma.dataField.findMany({ where: { tableId, deletedAt: null }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
    const byName = new Map(active.map((field) => [field.name, field]));
    const result: Record<string, BusinessFieldResolution> = {};
    for (const [index, spec] of specs.entries()) {
      if (spec.fieldType === "formula") continue;
      const existing = byName.get(spec.name);
      const config = this.fieldConfig(spec, targetTableId, { ...(dependencyFields ?? {}), ...result });
      if (existing) {
        if (existing.fieldType !== spec.fieldType || !this.compatibleFieldFlags(existing, spec) || !this.sameRecord(config, existing.config)) {
          throw this.conflict(`业务字段配置冲突：${spec.name}`, { tableId, fieldId: existing.id });
        }
        result[spec.key] = { id: existing.id, key: spec.key, name: existing.name, fieldType: existing.fieldType, config: this.record(existing.config) };
        continue;
      }
      // A freshly created table starts with the generic default field. Reuse it as the frozen primary field.
      const defaultField = active[index === 0 ? 0 : -1];
      if (index === 0 && defaultField && defaultField.name === "名称" && spec.fieldType === "text") {
        await this.fields.update(defaultField.id, { name: spec.name, required: spec.required ?? false }, context);
        await this.tables.setPrimaryField(tableId, defaultField.id, context);
        result[spec.key] = { id: defaultField.id, key: spec.key, name: spec.name, fieldType: spec.fieldType, config: {} };
        continue;
      }
      const created = await this.fields.create(tableId, {
        name: spec.name,
        fieldType: spec.fieldType,
        required: spec.required,
        readonly: spec.readonly,
        uniqueValue: spec.uniqueValue,
        config,
      }, context);
      result[spec.key] = { id: created.id, key: spec.key, name: created.name, fieldType: created.fieldType, config: created.config };
    }
    // Ensure a pre-existing table's first business field is primary without changing unrelated fields.
    const table = await this.prisma.dataTable.findUnique({ where: { id: tableId }, select: { primaryFieldId: true } });
    const primary = result[specs[0]!.key];
    if (primary && table?.primaryFieldId !== primary.id) await this.tables.setPrimaryField(tableId, primary.id, context);
    return result;
  }

  private async ensureFormulaFields(tableId: string, fields: Record<string, BusinessFieldResolution>, context: AdminActionContext): Promise<void> {
    const contractAmount = fields.contractAmount?.id;
    const paidAmount = fields.paidAmount?.id;
    if (!contractAmount || !paidAmount) throw this.conflict("合同金额字段缺失");
    const specs = contractFields.filter((spec) => spec.fieldType === "formula");
    for (const spec of specs) {
      const config = spec.key === "remainingReceivable"
        ? formulaConfig({ contractAmount, paidAmount })
        : paymentStatusFormula({ contractAmount, paidAmount });
      const existing = await this.prisma.dataField.findFirst({ where: { tableId, name: spec.name, deletedAt: null } });
      if (!existing) {
        const created = await this.fields.create(tableId, { name: spec.name, fieldType: "formula", readonly: true, config }, context);
        fields[spec.key] = { id: created.id, key: spec.key, name: created.name, fieldType: created.fieldType, config: created.config };
      } else if (existing.fieldType !== "formula" || !this.sameRecord(existing.config, config)) {
        throw this.conflict(`公式字段配置冲突：${spec.name}`, { fieldId: existing.id });
      } else {
        fields[spec.key] = { id: existing.id, key: spec.key, name: existing.name, fieldType: existing.fieldType, config: this.record(existing.config) };
      }
    }
  }

  private async ensureViews(resolution: BusinessConfigurationResolution, context: AdminActionContext, user: AuthUserDto, approvedContactRevision = false): Promise<void> {
    const manifest = buildManifest({
      contractsTableId: resolution.contracts.id,
      contracts: Object.fromEntries(Object.values(resolution.contracts.fields).map((field) => [field.key, field.id])),
      participants: Object.fromEntries(Object.values(resolution.participants.fields).map((field) => [field.key, field.id])),
    });
    for (const tableKey of ["contracts", "participants"] as const) {
      const table = resolution[tableKey];
      const specs = manifest.tables[tableKey].views;
      const existing = await this.prisma.view.findMany({ where: { tableId: table.id, deletedAt: null }, include: { filters: true, sorts: true, groups: true } });
      for (const spec of specs) {
        const found = existing.find((view) => view.name === spec.name);
        if (!found) {
          await this.views.create(table.id, this.viewInput(spec), user, context);
          continue;
        }
        const same = this.viewMatches(found, spec);
        if (!same && approvedContactRevision && tableKey === "contracts" && this.previousContactViewMatches(found, spec, resolution)) {
          await this.views.update(found.id, this.viewInput(spec), user, context);
          continue;
        }
        if (!same) throw this.conflict(`业务 View 配置冲突：${spec.name}`, { viewId: found.id });
      }
    }
  }

  private viewInput(spec: BusinessViewSpec) {
    return {
      name: spec.name,
      config: { filterConjunction: "all", fieldOrder: spec.fieldOrder, hiddenFieldIds: [], columnWidths: {}, frozenFieldIds: [] },
      filters: spec.filters ?? [],
      sorts: spec.sorts ?? [],
      groups: spec.groups ?? [],
    };
  }

  private viewMatches(view: { config: unknown; filters: Array<{ fieldId: string; operator: string; value: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> }, spec: BusinessViewSpec): boolean {
    const config = this.record(view.config);
    return JSON.stringify(config.fieldOrder) === JSON.stringify(spec.fieldOrder)
      && JSON.stringify(view.filters.map((item) => ({ fieldId: item.fieldId, operator: item.operator, ...(item.value === null ? {} : { value: item.value }) }))) === JSON.stringify(spec.filters ?? [])
      && JSON.stringify(view.sorts.map((item) => ({ fieldId: item.fieldId, direction: item.direction }))) === JSON.stringify(spec.sorts ?? [])
      && JSON.stringify(view.groups.map((item) => ({ fieldId: item.fieldId, direction: item.direction }))) === JSON.stringify(spec.groups ?? []);
  }

  private previousContactViewMatches(
    view: { config: unknown; filters: Array<{ fieldId: string; operator: string; value: unknown }>; sorts: Array<{ fieldId: string; direction: string }>; groups: Array<{ fieldId: string; direction: string }> },
    spec: BusinessViewSpec,
    resolution: BusinessConfigurationResolution,
  ): boolean {
    const approvedFieldIds = new Set(["contractContact", "phone", "email"].map((key) => resolution.contracts.fields[key]?.id).filter((id): id is string => Boolean(id)));
    return this.viewMatches(view, { ...spec, fieldOrder: spec.fieldOrder.filter((fieldId) => !approvedFieldIds.has(fieldId)) });
  }

  private isApprovedContactRevision(differences: string[]): boolean {
    const allowed = new Set(["合同联系人", "电话", "邮箱"].map((name) => `缺少字段：${CUSTOMER_CONTRACT_STANDARD.tables.contracts}.${name}`));
    return differences.length > 0 && differences.every((difference) => allowed.has(difference));
  }

  private async resolve(): Promise<BusinessConfigurationStatus> {
    const differences: string[] = [];
    const tables = await this.prisma.dataTable.findMany({ where: { deletedAt: null }, include: { fields: true, views: { include: { filters: true, sorts: true, groups: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const activeByName = new Map<string, typeof tables>();
    for (const table of tables) activeByName.set(table.name, [...(activeByName.get(table.name) ?? []), table]);
    const resolveTable = async (tableKey: "contracts" | "participants"): Promise<BusinessTableResolution | null> => {
      const name = CUSTOMER_CONTRACT_STANDARD.tables[tableKey];
      const matches = activeByName.get(name) ?? [];
      if (matches.length !== 1) {
        differences.push(matches.length === 0 ? `缺少业务表：${name}` : `业务表不唯一：${name}`);
        return null;
      }
      const table = matches[0]!;
      const specs = tableKey === "contracts" ? contractFields : participantFields;
      const fieldByName = new Map(table.fields.filter((field) => field.deletedAt === null).map((field) => [field.name, field]));
      const fieldResolution: Record<string, BusinessFieldResolution> = {};
      for (const spec of specs) {
        const field = fieldByName.get(spec.name);
        if (!field) { differences.push(`缺少字段：${name}.${spec.name}`); continue; }
        fieldResolution[spec.key] = { id: field.id, key: spec.key, name: field.name, fieldType: field.fieldType, config: this.record(field.config) };
        if (field.fieldType !== spec.fieldType) differences.push(`字段类型不匹配：${name}.${spec.name}`);
        if (spec.required !== undefined && field.required !== spec.required) differences.push(`字段必填配置不匹配：${name}.${spec.name}`);
        if (spec.readonly !== undefined && field.readonly !== spec.readonly) differences.push(`字段只读配置不匹配：${name}.${spec.name}`);
        if (spec.uniqueValue !== undefined && field.uniqueValue !== spec.uniqueValue) differences.push(`字段唯一配置不匹配：${name}.${spec.name}`);
      }
      for (const deprecated of CUSTOMER_CONTRACT_STANDARD.deprecatedFieldNames) if (fieldByName.has(deprecated)) differences.push(`存在废弃字段：${name}.${deprecated}`);
      const views: Record<string, { id: string; name: string }> = {};
      const viewSpecs = tableKey === "contracts" ? ["customer", "contracts"] : ["participantAll", "participantPreview", "signed", "unsigned"];
      for (const key of viewSpecs) {
        const viewName = CUSTOMER_CONTRACT_STANDARD.views[key as keyof typeof CUSTOMER_CONTRACT_STANDARD.views];
        const view = table.views.find((candidate) => candidate.name === viewName && candidate.deletedAt === null);
        if (!view) differences.push(`缺少业务 View：${name}.${viewName}`);
        else views[key] = { id: view.id, name: view.name };
      }
      return { id: table.id, name: table.name, fields: fieldResolution, views };
    };
    const contracts = await resolveTable("contracts");
    const participants = await resolveTable("participants");
    if (activeByName.has("标准库")) differences.push("不应存在独立物理表：标准库");
    for (const name of [CUSTOMER_CONTRACT_STANDARD.views.customer, CUSTOMER_CONTRACT_STANDARD.views.contracts, ...Object.values(CUSTOMER_CONTRACT_STANDARD.views).filter((value) => value !== CUSTOMER_CONTRACT_STANDARD.views.customer && value !== CUSTOMER_CONTRACT_STANDARD.views.contracts)]) {
      if (activeByName.has(name)) differences.push(`管理 View 不得作为物理表：${name}`);
    }
    if (!contracts || !participants) return { key: CUSTOMER_CONTRACT_STANDARD.key, status: "FAIL", differences, resolution: null };
    const resolution = { contracts, participants };
    const tablesById = new Map(tables.map((table) => [table.id, table]));
    if (tablesById.get(contracts.id)?.primaryFieldId !== contracts.fields.customerUnit?.id) differences.push(`主字段不匹配：${contracts.name}.客户单位`);
    if (tablesById.get(participants.id)?.primaryFieldId !== participants.fields.standardName?.id) differences.push(`主字段不匹配：${participants.name}.标准名称`);
    const requiredContractKeys = contractFields.map((field) => field.key);
    const requiredParticipantKeys = participantFields.map((field) => field.key);
    if (requiredContractKeys.some((key) => !contracts.fields[key]) || requiredParticipantKeys.some((key) => !participants.fields[key])) {
      return { key: CUSTOMER_CONTRACT_STANDARD.key, status: "FAIL", differences, resolution };
    }
    const manifest = buildManifest({
      contractsTableId: contracts.id,
      contracts: Object.fromEntries(Object.values(contracts.fields).map((field) => [field.key, field.id])),
      participants: Object.fromEntries(Object.values(participants.fields).map((field) => [field.key, field.id])),
    });
    if (contracts.fields.remainingReceivable && !this.sameRecord(contracts.fields.remainingReceivable.config, manifest.tables.contracts.fields.find((field) => field.key === "remainingReceivable")?.config)) differences.push("剩余应收公式配置不匹配");
    if (contracts.fields.paymentStatus && !this.sameRecord(contracts.fields.paymentStatus.config, manifest.tables.contracts.fields.find((field) => field.key === "paymentStatus")?.config)) differences.push("付款状态公式配置不匹配");
    const relation = participants.fields.relatedContracts;
    if (!relation || !this.sameRecord(relation.config, { targetTableId: contracts.id, multiple: true })) differences.push("关联合同 Relation 配置不匹配");
    for (const tableKey of ["contracts", "participants"] as const) {
      const table = tablesById.get(resolution[tableKey].id);
      if (!table) continue;
      for (const spec of manifest.tables[tableKey].views) {
        const view = table.views.find((candidate) => candidate.name === spec.name && candidate.deletedAt === null);
        if (view && !this.viewMatches(view, spec)) differences.push(`业务 View 配置不匹配：${resolution[tableKey].name}.${spec.name}`);
      }
      const expectedFields = manifest.tables[tableKey].fields;
      for (const spec of expectedFields) {
        const actual = resolution[tableKey].fields[spec.key];
        if (actual && spec.fieldType !== "formula" && !this.sameRecord(actual.config, spec.config ?? {})) differences.push(`字段配置不匹配：${resolution[tableKey].name}.${spec.name}`);
      }
    }
    return { key: CUSTOMER_CONTRACT_STANDARD.key, status: differences.length === 0 ? "PASS" : "FAIL", differences, resolution };
  }

  private verifyResolved(status: BusinessConfigurationStatus): BusinessConfigurationStatus { return status; }

  private fieldConfig(spec: BusinessFieldSpec, targetTableId?: string, existing?: Record<string, BusinessFieldResolution>): Record<string, unknown> {
    if (spec.fieldType === "relation") return { targetTableId, multiple: true };
    if (spec.fieldType === "rollup") {
      return spec.key === "contractCount"
        ? { relationFieldId: existing?.relatedContracts?.id, aggregation: "count" }
        : { relationFieldId: existing?.relatedContracts?.id, targetFieldId: existing?.contractAmount?.id, aggregation: "sum" };
    }
    return { ...(spec.config ?? {}) };
  }

  private compatibleFieldFlags(existing: { required: boolean; readonly: boolean; uniqueValue: boolean }, spec: BusinessFieldSpec): boolean {
    return (spec.required === undefined || existing.required === spec.required) && (spec.readonly === undefined || existing.readonly === spec.readonly) && (spec.uniqueValue === undefined || existing.uniqueValue === spec.uniqueValue);
  }

  private sameRecord(left: unknown, right: unknown): boolean {
    return JSON.stringify(this.canonical(left ?? {})) === JSON.stringify(this.canonical(right ?? {}));
  }

  private canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((entry) => this.canonical(entry));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, this.canonical(entry)]));
  }

  private record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  private conflict(message: string, details: Record<string, unknown> = {}): ApiException {
    return new ApiException(HttpStatus.CONFLICT, "BUSINESS_CONFIGURATION_CONFLICT", message, details);
  }
}
