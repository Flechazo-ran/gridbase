import { Injectable, Logger } from "@nestjs/common";

import { PrismaService } from "../database/prisma.service";
import type { Prisma } from "../generated/prisma/client";

/**
 * Stable metadata names used by the runtime business services. The standard
 * management surface keeps its historical internal name; the web app presents
 * it as "标准管理表" for compatibility with existing links and permissions.
 */
export const BUSINESS_BOOTSTRAP_TABLES = {
  contracts: "客户合同信息总表",
  customers: "客户管理表",
  standardManagement: "合同管理表",
  standards: "标准库",
  units: "单位信息库",
  participantImports: "参编名单导入表",
} as const;

export const BUSINESS_BOOTSTRAP_DISPLAY_NAMES = {
  [BUSINESS_BOOTSTRAP_TABLES.standardManagement]: "标准管理表",
} as const;

type Transaction = Prisma.TransactionClient;
type JsonObject = Prisma.InputJsonObject;

interface FieldSpec {
  name: string;
  fieldType: string;
  required?: boolean;
  readonly?: boolean;
  uniqueValue?: boolean;
  config?: JsonObject;
  options?: Array<{ label: string; color?: string }>;
}

interface TableSpec {
  key: keyof typeof BUSINESS_BOOTSTRAP_TABLES;
  slug: string;
  name: string;
  description: string;
  fields: (context: BootstrapContext) => FieldSpec[];
  view: {
    name: string;
    groups?: string[];
    sorts?: string[];
    hiddenFields?: string[];
    fieldOrder?: string[];
    groupAggregations?: string[];
  };
}

interface BootstrapContext {
  contractsId: string;
  standardsId: string;
  unitsId: string;
}

export interface BusinessBootstrapVerification {
  status: "PASS" | "FAIL";
  tables: string[];
  missingTables: string[];
  missingFields: string[];
  invalidRelations: string[];
  missingViews: string[];
  missingOptions: string[];
  admin: { id: string; username: string; implicitAllPermissions: boolean } | null;
  derivedRecordCounts: Record<string, number>;
  errors: string[];
}

const currency: JsonObject = { currency: "CNY", precision: 2 };
const date: JsonObject = { includeTime: false, format: "YYYY-MM-DD" };
const attachment: JsonObject = { multiple: true, maxFiles: 20 };

function relation(targetTableId: string, multiple = false): JsonObject {
  return { targetTableId, multiple };
}

function formula(expression: string, resultType: string): JsonObject {
  return { expression, resultType, calculated: true };
}

const tableSpecs: TableSpec[] = [
  {
    key: "contracts",
    slug: "customer-contract",
    name: BUSINESS_BOOTSTRAP_TABLES.contracts,
    description: "合同事实唯一来源；客户管理表和标准管理表均从本表动态派生。",
    fields: ({ standardsId, unitsId }) => [
      { name: "客户单位", fieldType: "relation", required: true, config: relation(unitsId) },
      { name: "标准名称", fieldType: "relation", required: true, config: relation(standardsId) },
      { name: "签约日期", fieldType: "date", config: date },
      { name: "合同联系人", fieldType: "text", required: true },
      {
        name: "负责人",
        fieldType: "single_select",
        options: [
          { label: "张三", color: "blue" },
          { label: "李四", color: "green" },
          { label: "王五", color: "gold" },
        ],
      },
      { name: "电话", fieldType: "text" },
      { name: "邮箱", fieldType: "text" },
      { name: "合同金额", fieldType: "currency", required: true, config: currency },
      { name: "累计到账金额", fieldType: "currency", config: currency },
      {
        name: "剩余应收",
        fieldType: "currency",
        readonly: true,
        config: formula('COALESCE(FIELD("合同金额"), 0) - COALESCE(FIELD("累计到账金额"), 0)', "currency"),
      },
      {
        name: "付款状态",
        fieldType: "single_select",
        readonly: true,
        config: formula('IF(FIELD("累计到账金额") >= FIELD("合同金额"), "已付清", IF(FIELD("累计到账金额") > 0, "部分付款", "未付款"))', "text"),
        options: [
          { label: "未付款", color: "red" },
          { label: "部分付款", color: "gold" },
          { label: "已付清", color: "green" },
        ],
      },
      {
        name: "参编状态",
        fieldType: "single_select",
        readonly: true,
        options: [
          { label: "已参编已签合同", color: "green" },
          { label: "已签合同未列入参编名单", color: "orange" },
        ],
      },
      { name: "备注", fieldType: "long_text" },
      { name: "附件", fieldType: "attachment", config: attachment },
      { name: "系统记录标识", fieldType: "text", required: true, readonly: true },
    ],
    view: { name: "全部合同", sorts: ["签约日期"] },
  },
  {
    key: "customers",
    slug: "customer",
    name: BUSINESS_BOOTSTRAP_TABLES.customers,
    description: "从合同事实动态派生的客户视图；不保存合同副本。",
    fields: ({ standardsId, unitsId, contractsId }) => [
      { name: "客户单位", fieldType: "relation", readonly: true, config: relation(unitsId) },
      { name: "标准名称", fieldType: "relation", readonly: true, config: relation(standardsId) },
      { name: "负责人", fieldType: "single_select", readonly: true },
      { name: "合同金额", fieldType: "currency", readonly: true, config: currency },
      { name: "已支付金额", fieldType: "currency", readonly: true, config: currency },
      { name: "未支付金额", fieldType: "currency", readonly: true, config: currency },
      { name: "签订时间", fieldType: "date", readonly: true, config: date },
      { name: "参编状态", fieldType: "single_select", readonly: true },
      { name: "附件", fieldType: "attachment", readonly: true, config: { ...attachment, sourceTableId: contractsId } },
      { name: "备注", fieldType: "long_text", readonly: true },
    ],
    view: {
      name: "按客户分组",
      groups: ["客户单位"],
      hiddenFields: ["客户单位"],
      fieldOrder: ["标准名称", "负责人", "合同金额", "已支付金额", "未支付金额", "签订时间", "参编状态", "附件", "备注"],
      groupAggregations: ["合同金额", "已支付金额", "未支付金额"],
    },
  },
  {
    key: "standardManagement",
    slug: "standard",
    name: BUSINESS_BOOTSTRAP_TABLES.standardManagement,
    description: "标准管理表（用户可见名称）；按 standardId + unitId 动态聚合，不保存合同副本。",
    fields: ({ standardsId, unitsId, contractsId }) => [
      { name: "标准名称", fieldType: "relation", readonly: true, config: relation(standardsId) },
      { name: "原始参编顺序", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "客户单位", fieldType: "relation", readonly: true, config: relation(unitsId) },
      { name: "负责人", fieldType: "single_select", readonly: true },
      { name: "参编状态", fieldType: "single_select", readonly: true, options: [
        { label: "已参编已签合同", color: "green" },
        { label: "已参编未签合同", color: "gold" },
        { label: "已签合同未列入参编名单", color: "orange" },
      ] },
      { name: "合同数量", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "合同金额", fieldType: "currency", readonly: true, config: currency },
      { name: "已支付金额", fieldType: "currency", readonly: true, config: currency },
      { name: "未支付金额", fieldType: "currency", readonly: true, config: currency },
      { name: "签订时间", fieldType: "date", readonly: true, config: date },
      { name: "附件", fieldType: "attachment", readonly: true, config: { ...attachment, sourceTableId: contractsId } },
      { name: "备注", fieldType: "long_text", readonly: true },
    ],
    view: {
      name: "按标准分组",
      groups: ["标准名称"],
      sorts: ["原始参编顺序"],
      hiddenFields: ["标准名称"],
      fieldOrder: ["原始参编顺序", "客户单位", "负责人", "参编状态", "合同数量", "合同金额", "已支付金额", "未支付金额", "签订时间", "附件", "备注"],
      groupAggregations: ["合同数量", "合同金额", "已支付金额", "未支付金额"],
    },
  },
  {
    key: "standards",
    slug: "standard-library",
    name: BUSINESS_BOOTSTRAP_TABLES.standards,
    description: "标准实体主数据、当前正式参编关系和名单版本入口。",
    fields: () => [
      { name: "标准名称", fieldType: "text", required: true, uniqueValue: true },
      { name: "标准编号", fieldType: "text" },
      { name: "标准类型", fieldType: "text" },
      { name: "标准状态", fieldType: "single_select", options: [{ label: "在编", color: "blue" }, { label: "已完成", color: "green" }] },
      { name: "备注", fieldType: "long_text" },
      { name: "参编单位", fieldType: "long_text", readonly: true },
      { name: "参编单位数", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "已签合同参编数", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "已参编未签合同数", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "名单外合同单位数", fieldType: "number", readonly: true, config: { precision: 0 } },
    ],
    view: { name: "全部标准", sorts: ["标准名称"] },
  },
  {
    key: "units",
    slug: "organization-library",
    name: BUSINESS_BOOTSTRAP_TABLES.units,
    description: "仅保存签合同客户单位的客户信息。",
    fields: () => [
      { name: "单位名称", fieldType: "text", required: true, uniqueValue: true },
      { name: "单位简称", fieldType: "text" },
      { name: "单位类型", fieldType: "single_select", options: ["企业", "高校", "科研院所", "事业单位", "协会 / 学会", "政府部门", "其他"].map((label) => ({ label })) },
      { name: "联系人", fieldType: "text" },
      { name: "联系方式", fieldType: "text" },
      { name: "备注", fieldType: "long_text" },
    ],
    view: { name: "全部单位", sorts: ["单位名称"] },
  },
  {
    key: "participantImports",
    slug: "participant-import",
    name: BUSINESS_BOOTSTRAP_TABLES.participantImports,
    description: "完整参编名单导入入口；正式名单写入 ParticipantListVersion/Member。",
    fields: ({ standardsId }) => [
      { name: "导入任务", fieldType: "text", required: true },
      { name: "标准名称", fieldType: "relation", required: true, config: relation(standardsId) },
      { name: "原始参编单位名单", fieldType: "long_text", required: true },
      { name: "处理状态", fieldType: "single_select", options: [{ label: "待处理" }, { label: "已完成" }, { label: "失败" }] },
      { name: "导入批次号", fieldType: "number", config: { precision: 0 } },
      { name: "生成记录数", fieldType: "number", readonly: true, config: { precision: 0 } },
      { name: "处理说明", fieldType: "long_text" },
    ],
    view: { name: "全部记录", sorts: ["导入任务"] },
  },
];

// These optional helper fields existed as plain text in early deployments.
// Preserve their values while allowing the new empty-database definition to
// use a select field; core Relation fields remain strict and are verified.
const LEGACY_TEXT_FIELDS = new Set(["处理状态"]);

function asJson(value: unknown): JsonObject {
  return value as JsonObject;
}

@Injectable()
export class BusinessBootstrapService {
  private readonly logger = new Logger(BusinessBootstrapService.name);

  constructor(private readonly prisma: PrismaService) {}

  async run(): Promise<BusinessBootstrapVerification> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('internal-multitable:business-bootstrap', 0))`;
      const admin = await tx.user.findFirst({ where: { isAdmin: true, status: "active", deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      if (!admin) throw new Error("business bootstrap requires an active administrator; run db:seed first");

      const tables = new Map<string, { id: string; primaryFieldId: string | null; slug: string }>();
      let nextPosition = (await tx.dataTable.aggregate({ where: { deletedAt: null }, _max: { position: true } }))._max.position ?? -1;
      for (const spec of tableSpecs) {
        const matches = await tx.dataTable.findMany({ where: { name: spec.name, deletedAt: null }, select: { id: true, primaryFieldId: true, slug: true } });
        if (matches.length > 1) throw new Error(`business bootstrap found duplicate active table: ${spec.name}`);
        const table = matches[0] ?? await tx.dataTable.create({ data: { slug: spec.slug, name: spec.name, description: spec.description, position: ++nextPosition, createdById: admin.id } });
        tables.set(spec.key, table);
        if (!table.primaryFieldId) {
          const first = await tx.dataField.findFirst({ where: { tableId: table.id, deletedAt: null }, orderBy: [{ position: "asc" }, { id: "asc" }] });
          if (first) {
            await tx.dataTable.update({ where: { id: table.id }, data: { primaryFieldId: first.id } });
            table.primaryFieldId = first.id;
          }
        }
      }

      const context: BootstrapContext = {
        contractsId: tables.get("contracts")!.id,
        standardsId: tables.get("standards")!.id,
        unitsId: tables.get("units")!.id,
      };
      for (const spec of tableSpecs) {
        const table = tables.get(spec.key)!;
        const fields = await this.ensureFields(tx, table.id, spec.fields(context));
        const primary = fields.find((field) => field.name === spec.fields(context)[0]!.name) ?? fields[0];
        if (!table.primaryFieldId && primary) {
          await tx.dataTable.update({ where: { id: table.id }, data: { primaryFieldId: primary.id } });
          table.primaryFieldId = primary.id;
        }
        await this.ensureView(tx, table.id, spec.view, fields, admin.id);
        await tx.dataTable.update({ where: { id: table.id }, data: { description: spec.description } });
      }
      this.logger.log(`business bootstrap metadata ready for ${tableSpecs.length} tables`);
    }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 120_000 });
    return this.verify();
  }

  async verify(): Promise<BusinessBootstrapVerification> {
    const errors: string[] = [];
    const active = await this.prisma.dataTable.findMany({ where: { deletedAt: null }, include: { fields: { where: { deletedAt: null }, include: { options: { where: { deletedAt: null } } } }, views: { where: { deletedAt: null } } }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
    const byName = new Map(active.map((table) => [table.name, table]));
    const missingTables = tableSpecs.filter((spec) => !byName.has(spec.name)).map((spec) => spec.name);
    const context: BootstrapContext = {
      contractsId: byName.get(BUSINESS_BOOTSTRAP_TABLES.contracts)?.id ?? "",
      standardsId: byName.get(BUSINESS_BOOTSTRAP_TABLES.standards)?.id ?? "",
      unitsId: byName.get(BUSINESS_BOOTSTRAP_TABLES.units)?.id ?? "",
    };
    const missingFields: string[] = [];
    const invalidRelations: string[] = [];
    const missingViews: string[] = [];
    const missingOptions: string[] = [];
    for (const spec of tableSpecs) {
      const table = byName.get(spec.name);
      if (!table) continue;
      const fields = new Map(table.fields.map((field) => [field.name, field]));
      for (const field of spec.fields(context)) {
        const actual = fields.get(field.name);
        if (!actual) { missingFields.push(`${spec.name}.${field.name}`); continue; }
        const actualLabels = new Set(actual.options.map((option) => option.label));
        for (const option of field.options ?? []) if (!actualLabels.has(option.label)) missingOptions.push(`${spec.name}.${field.name}.${option.label}`);
        if (field.fieldType === "relation") {
          const expected = field.config?.targetTableId;
          const actualConfig = actual.config as Record<string, unknown>;
          if (actual.fieldType !== "relation" || actualConfig.targetTableId !== expected || actualConfig.multiple !== field.config?.multiple) invalidRelations.push(`${spec.name}.${field.name}`);
        }
      }
      if (!table.views.some((view) => view.name === spec.view.name)) missingViews.push(`${spec.name}.${spec.view.name}`);
    }
    const admin = await this.prisma.user.findFirst({ where: { isAdmin: true, status: "active", deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, username: true, isAdmin: true } });
    const derivedRecordCounts: Record<string, number> = {};
    for (const name of [BUSINESS_BOOTSTRAP_TABLES.customers, BUSINESS_BOOTSTRAP_TABLES.standardManagement]) {
      const table = byName.get(name);
      if (table) derivedRecordCounts[name] = await this.prisma.record.count({ where: { tableId: table.id, deletedAt: null } });
    }
    if (!admin) errors.push("active administrator is missing");
    if (missingTables.length || missingFields.length || invalidRelations.length || missingViews.length || missingOptions.length) errors.push("business metadata is incomplete");
    if (Object.values(derivedRecordCounts).some((count) => count !== 0)) errors.push("derived business tables contain physical records");
    return {
      status: errors.length === 0 ? "PASS" : "FAIL",
      tables: active.map((table) => table.name), missingTables, missingFields, invalidRelations, missingViews, missingOptions,
      admin: admin ? { id: admin.id, username: admin.username, implicitAllPermissions: true } : null,
      derivedRecordCounts, errors,
    };
  }

  private async ensureFields(tx: Transaction, tableId: string, specs: FieldSpec[]): Promise<Array<{ id: string; name: string }>> {
    const existing = await tx.dataField.findMany({ where: { tableId, deletedAt: null }, select: { id: true, name: true, fieldType: true, required: true, readonly: true, uniqueValue: true, config: true }, orderBy: [{ position: "asc" }, { id: "asc" }] });
    const byName = new Map(existing.map((field) => [field.name, field]));
    const result: Array<{ id: string; name: string }> = [];
    for (const [position, spec] of specs.entries()) {
      const current = byName.get(spec.name);
      if (current) {
        if (current.fieldType !== spec.fieldType && !LEGACY_TEXT_FIELDS.has(spec.name)) throw new Error(`business bootstrap field type conflict: ${spec.name}`);
        result.push({ id: current.id, name: current.name });
        await this.ensureOptions(tx, current.id, spec.options ?? []);
        continue;
      }
      await tx.dataField.updateMany({
        where: { tableId, deletedAt: null, position: { gte: position } },
        data: { position: { increment: 1 } },
      });
      const created = await tx.dataField.create({ data: { tableId, name: spec.name, fieldType: spec.fieldType, position, required: spec.required ?? false, readonly: spec.readonly ?? false, uniqueValue: spec.uniqueValue ?? false, config: asJson(spec.config ?? {}) } });
      result.push({ id: created.id, name: created.name });
      await this.ensureOptions(tx, created.id, spec.options ?? []);
    }
    return result;
  }

  private async ensureOptions(tx: Transaction, fieldId: string, options: Array<{ label: string; color?: string }>): Promise<void> {
    for (const [position, option] of options.entries()) {
      const existing = await tx.fieldOption.findFirst({ where: { fieldId, label: option.label }, orderBy: [{ position: "asc" }, { id: "asc" }] });
      if (existing) {
        if (existing.deletedAt) await tx.fieldOption.update({ where: { id: existing.id }, data: { deletedAt: null, position, color: option.color ?? existing.color } });
      } else await tx.fieldOption.create({ data: { fieldId, label: option.label, color: option.color, position } });
    }
  }

  private async ensureView(tx: Transaction, tableId: string, spec: TableSpec["view"], fields: Array<{ id: string; name: string }>, adminId: string): Promise<void> {
    const fieldId = new Map(fields.map((field) => [field.name, field.id]));
    const existing = await tx.view.findFirst({ where: { tableId, name: spec.name, deletedAt: null } });
    const hiddenFieldIds = (spec.hiddenFields ?? []).flatMap((name) => fieldId.get(name) ? [fieldId.get(name)!] : []);
    const explicitOrder = (spec.fieldOrder ?? fields.map((field) => field.name))
      .flatMap((name) => fieldId.get(name) ? [fieldId.get(name)!] : []);
    const fieldOrder = [...explicitOrder, ...fields.map((field) => field.id).filter((id) => !explicitOrder.includes(id))];
    const groupAggregations = Object.fromEntries((spec.groupAggregations ?? [])
      .flatMap((name) => fieldId.get(name) ? [[fieldId.get(name)!, "sum"]] : []));
    const config = {
      filterConjunction: "all",
      hiddenFieldIds,
      fieldOrder,
      columnWidths: {},
      frozenFieldIds: [],
      searchMode: "results_only",
      fillRules: [],
      groupAggregations,
      expandedGroupKeys: [],
      showGroupRecordCount: true,
    };
    const view = existing
      ? await tx.view.update({ where: { id: existing.id }, data: { position: 0, config: asJson(config) } })
      : await tx.view.create({ data: { tableId, name: spec.name, type: "grid", position: 0, config: asJson(config), createdById: adminId } });
    await tx.viewFilter.deleteMany({ where: { viewId: view.id } });
    await tx.viewSort.deleteMany({ where: { viewId: view.id } });
    await tx.viewGroup.deleteMany({ where: { viewId: view.id } });
    if (spec.sorts?.length) await tx.viewSort.createMany({ data: spec.sorts.flatMap((name, position) => fieldId.get(name) ? [{ viewId: view.id, fieldId: fieldId.get(name)!, direction: "asc", position }] : []) });
    if (spec.groups?.length) await tx.viewGroup.createMany({ data: spec.groups.flatMap((name, position) => fieldId.get(name) ? [{ viewId: view.id, fieldId: fieldId.get(name)!, direction: "asc", position }] : []) });
  }

}
