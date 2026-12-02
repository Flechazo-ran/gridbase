import { LEGACY_TABLE_NAMES } from "./migration.constants";
import type {
  LegacyFieldAudit,
  LegacyFieldDisposition,
  LegacySnapshot,
  LegacyTableSnapshot,
} from "./migration.types";

interface FieldRule {
  disposition: LegacyFieldDisposition;
  targetTable?: string;
  targetField?: string;
  reason: string;
}

const contractRules: Record<string, FieldRule> = {
  "单位名称": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "客户单位", reason: "通过单位基础库 Relation 解析正式单位全称" },
  "标准": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "标准名称", reason: "通过标准库 Relation 解析标准名称" },
  "签订时间": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "签约日期", reason: "按 Legacy timezone 转为 date-only" },
  "合同金额": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "合同金额", reason: "有限数值原样迁移" },
  "已支付金额": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "累计到账金额", reason: "有限数值原样迁移" },
  "备注": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "备注", reason: "富文本片段确定性转为 long_text" },
  "未支付金额": { disposition: "DERIVED", targetTable: "客户合同信息表", targetField: "剩余应收", reason: "由 Business configuration Formula 动态计算，禁止导入缓存值" },
  "参编名单匹配数量": { disposition: "DERIVED", reason: "由 Target Relation/Rollup 自然表达" },
  "参编名单状态": { disposition: "IGNORE", reason: "Legacy workflow 状态，不属于冻结 Target schema" },
  "客户管理同步状态": { disposition: "IGNORE", reason: "Legacy mirror 同步状态，Target 使用 View 无需同步" },
  "合同管理同步状态": { disposition: "IGNORE", reason: "Legacy mirror 同步状态，Target 使用 View 无需同步" },
  "合同记录": { disposition: "DEPRECATED", reason: "Legacy 主显示值；Business configuration 已废弃合同编号语义" },
  "附件": { disposition: "IGNORE", reason: "Legacy migrationA 仅审计附件清单，不读取 bytes；冻结 Target 当前无业务 Attachment Field" },
  "合同联系人": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "合同联系人", reason: "Legacy migrationA.3 人工决定按合同逐行保留为 text" },
  "电话": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "电话", reason: "Legacy migrationA.3 人工决定按合同逐行保留为 text，不做号码解析" },
  "邮箱": { disposition: "MAPPED", targetTable: "客户合同信息表", targetField: "邮箱", reason: "Legacy migrationA.3 人工决定按合同逐行保留为 text，blank 保持 blank" },
  "负责人": { disposition: "UNMAPPED_FIELD", reason: "冻结 Target schema 无对应字段，Legacy migrationB 前需人工决定是否保留" },
};

const participantRules: Record<string, FieldRule> = {
  "标准名称": { disposition: "MAPPED", targetTable: "标准参编情况表", targetField: "标准名称", reason: "按 Option ID 解析 label 后确定性规范化" },
  "参编单位名称": { disposition: "MAPPED", targetTable: "标准参编情况表", targetField: "参编单位", reason: "NFKC、trim 与空白规范化" },
  "原始顺序": { disposition: "MAPPED", targetTable: "标准参编情况表", targetField: "参编顺序", reason: "仅迁移完整且无冲突的正整数顺序" },
  "备注": { disposition: "MAPPED", targetTable: "标准参编情况表", targetField: "备注", reason: "富文本片段确定性转为 long_text" },
  "导入批次号": { disposition: "REFERENCE_ONLY", reason: "只用于原始顺序冲突审计，不写入 Target" },
  "合同数量": { disposition: "DERIVED", targetTable: "标准参编情况表", targetField: "合同数量", reason: "由 Target Rollup 动态计算" },
  "合同金额合计": { disposition: "DERIVED", targetTable: "标准参编情况表", targetField: "合同金额合计", reason: "由 Target Rollup 动态计算" },
  "合同金额明细": { disposition: "DERIVED", reason: "旧计算展示值，Target 通过 Relation/Rollup 计算" },
  "签约排序值": { disposition: "DERIVED", reason: "旧展示排序辅助值，不是 Target 业务事实" },
  "参编方式": { disposition: "UNMAPPED_FIELD", reason: "冻结 Target schema 无对应字段，Legacy migrationB 前需人工决定是否保留" },
};

export function auditLegacyFields(snapshot: LegacySnapshot): LegacyFieldAudit[] {
  return snapshot.tables.flatMap((table) => table.fields.map((field) => {
    const rule = fieldRule(table, field.name);
    const values = table.records.map((record) => record.cells[field.id]?.value).filter(isNonblank);
    return {
      sourceTableId: table.id,
      sourceTableName: table.name,
      sourceFieldId: field.id,
      sourceFieldName: field.name,
      legacyType: field.type,
      disposition: rule.disposition,
      targetTable: rule.targetTable ?? null,
      targetField: rule.targetField ?? null,
      reason: rule.reason,
      nonblankCount: values.length,
      sampleSanitized: [...new Set(values.map(sanitizeSample).filter(Boolean))].slice(0, 3),
    } satisfies LegacyFieldAudit;
  }));
}

function fieldRule(table: LegacyTableSnapshot, fieldName: string): FieldRule {
  if (table.name === LEGACY_TABLE_NAMES.contracts) {
    return contractRules[fieldName] ?? { disposition: "UNMAPPED_FIELD", reason: "Source of Truth 中的未知字段，Legacy migrationB 前必须人工确认" };
  }
  if (table.name === LEGACY_TABLE_NAMES.participants) {
    return participantRules[fieldName] ?? { disposition: "UNMAPPED_FIELD", reason: "Source of Truth 中的未知字段，Legacy migrationB 前必须人工确认" };
  }
  if (table.name === LEGACY_TABLE_NAMES.customerMirror || table.name === LEGACY_TABLE_NAMES.contractMirror) {
    return { disposition: "IGNORE", reason: "Legacy mirror Table 不创建 Target Records" };
  }
  if (table.name === LEGACY_TABLE_NAMES.standards || table.name === LEGACY_TABLE_NAMES.units) {
    return { disposition: "REFERENCE_ONLY", reason: "Legacy reference Table 只辅助解析 Source of Truth，不创建 Target Table" };
  }
  if (table.name === LEGACY_TABLE_NAMES.participantImport) {
    return { disposition: "IGNORE", reason: "Legacy import helper 只作为审计证据，不创建 Target Records" };
  }
  return { disposition: "UNMAPPED_FIELD", reason: "未知 Legacy Table 的字段，禁止在人工确认前忽略" };
}

function isNonblank(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(isNonblank);
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).some(isNonblank);
  return true;
}

function sanitizeSample(value: unknown): string {
  const text = sampleText(value)
    .normalize("NFKC")
    .replace(/https?:\/\/\S+/giu, "[REDACTED_URL]")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gu, "[REDACTED_EMAIL]")
    .replace(/\+?\d[\d\s()-]{5,}\d/gu, "[REDACTED_PHONE]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/gu, "[REDACTED_TOKEN]")
    .replace(/[\r\n\t ]+/gu, " ")
    .trim();
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function sampleText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const richText = value.flatMap((item) => {
      if (typeof item === "string") return [item];
      if (typeof item === "object" && item !== null && !Array.isArray(item) && typeof (item as Record<string, unknown>).text === "string") {
        return [(item as Record<string, unknown>).text as string];
      }
      return [];
    }).join("");
    return richText || `[ARRAY:${value.length}]`;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object" && value !== null) return `[OBJECT:${Object.keys(value).length}]`;
  return "";
}
