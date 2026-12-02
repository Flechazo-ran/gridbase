import type { FormulaResultType, RollupAggregation } from "@internal-multitable/shared";

export const CUSTOMER_CONTRACT_STANDARD = {
  key: "customer-contract-standard",
  displayName: "客户合同与标准参编管理",
  tables: {
    contracts: "客户合同信息表",
    participants: "标准参编情况表",
  },
  views: {
    customer: "客户管理",
    contracts: "合同管理",
    participantAll: "全部参编单位",
    participantPreview: "标准参编情况预览",
    signed: "已签约单位",
    unsigned: "未签约单位",
  },
  deprecatedFieldNames: ["是否签订合同", "合同编号", "数据类型", "数据状态"] as const,
} as const;

export type BusinessTableKey = keyof typeof CUSTOMER_CONTRACT_STANDARD.tables;

export interface BusinessFieldSpec {
  key: string;
  name: string;
  fieldType: string;
  required?: boolean;
  readonly?: boolean;
  uniqueValue?: boolean;
  config?: Record<string, unknown>;
}

export interface BusinessViewSpec {
  key: string;
  name: string;
  fieldOrder: string[];
  filters?: Array<{ fieldId: string; operator: string; value?: unknown }>;
  sorts?: Array<{ fieldId: string; direction: string }>;
  groups?: Array<{ fieldId: string; direction: string }>;
}

export interface BusinessManifest {
  tables: Record<BusinessTableKey, { name: string; fields: BusinessFieldSpec[]; views: BusinessViewSpec[] }>;
}

const contractField = (key: string, name: string, fieldType: string, extra: Partial<BusinessFieldSpec> = {}): BusinessFieldSpec => ({
  key,
  name,
  fieldType,
  ...extra,
});

const participantField = (key: string, name: string, fieldType: string, extra: Partial<BusinessFieldSpec> = {}): BusinessFieldSpec => ({
  key,
  name,
  fieldType,
  ...extra,
});

export const contractFields: BusinessFieldSpec[] = [
  contractField("customerUnit", "客户单位", "text", { required: true, uniqueValue: false }),
  contractField("standardName", "标准名称", "text", { required: true }),
  contractField("signedDate", "签约日期", "date", { config: { includeTime: false, format: "YYYY-MM-DD" } }),
  contractField("contractContact", "合同联系人", "text", { required: false, readonly: false, uniqueValue: false }),
  contractField("phone", "电话", "text", { required: false, readonly: false, uniqueValue: false }),
  contractField("email", "邮箱", "text", { required: false, readonly: false, uniqueValue: false }),
  contractField("contractAmount", "合同金额", "currency", { config: { currency: "CNY", precision: 2 } }),
  contractField("paidAmount", "累计到账金额", "currency", { config: { currency: "CNY", precision: 2 } }),
  contractField("remainingReceivable", "剩余应收", "formula", { readonly: true }),
  contractField("paymentStatus", "付款状态", "formula", { readonly: true }),
  contractField("notes", "备注", "long_text"),
];

export const participantFields: BusinessFieldSpec[] = [
  participantField("standardName", "标准名称", "text", { required: true, uniqueValue: false }),
  participantField("participantUnit", "参编单位", "text", { required: true }),
  participantField("participantOrder", "参编顺序", "number", { required: true, config: { precision: 0 } }),
  participantField("relatedContracts", "关联合同", "relation", { config: { multiple: true } }),
  participantField("contractCount", "合同数量", "rollup", { readonly: true }),
  participantField("contractAmountSum", "合同金额合计", "rollup", { readonly: true }),
  participantField("notes", "备注", "long_text"),
];

export function formulaConfig(fieldIds: { contractAmount: string; paidAmount: string }): Record<string, unknown> {
  const contractAmount = `FIELD("${fieldIds.contractAmount}")`;
  const paidAmount = `FIELD("${fieldIds.paidAmount}")`;
  return {
    expression: `COALESCE(${contractAmount}, 0) - COALESCE(${paidAmount}, 0)`,
    resultType: "currency" satisfies FormulaResultType,
    currency: "CNY",
    precision: 2,
  };
}

export function paymentStatusFormula(fieldIds: { contractAmount: string; paidAmount: string }): Record<string, unknown> {
  const contractAmount = `COALESCE(FIELD("${fieldIds.contractAmount}"), 0)`;
  const paidAmount = `COALESCE(FIELD("${fieldIds.paidAmount}"), 0)`;
  return {
    expression: `IF(${contractAmount} > 0, IF(${paidAmount} >= ${contractAmount}, "已全额付款", IF(${paidAmount} > 0, "部分付款", "未付款")), IF(${paidAmount} > 0, "部分付款", "未付款"))`,
    resultType: "text" satisfies FormulaResultType,
  };
}

export function buildManifest(ids: {
  contractsTableId: string;
  contracts: Record<string, string>;
  participants: Record<string, string>;
}): BusinessManifest {
  const contract = ids.contracts;
  const participant = ids.participants;
  const contractOrder = contractFields.map((field) => contract[field.key]!);
  const participantOrder = participantFields.map((field) => participant[field.key]!);
  return {
    tables: {
      contracts: {
        name: CUSTOMER_CONTRACT_STANDARD.tables.contracts,
        fields: contractFields.map((field) => ({
          ...field,
          ...(field.key === "remainingReceivable" ? { config: formulaConfig({ contractAmount: contract.contractAmount!, paidAmount: contract.paidAmount! }) } : {}),
          ...(field.key === "paymentStatus" ? { config: paymentStatusFormula({ contractAmount: contract.contractAmount!, paidAmount: contract.paidAmount! }) } : {}),
        })),
        views: [
          {
            key: "customer",
            name: CUSTOMER_CONTRACT_STANDARD.views.customer,
            fieldOrder: contractOrder,
            groups: [{ fieldId: contract.customerUnit!, direction: "asc" }],
            sorts: [
              { fieldId: contract.signedDate!, direction: "desc" },
              { fieldId: contract.standardName!, direction: "asc" },
            ],
          },
          {
            key: "contracts",
            name: CUSTOMER_CONTRACT_STANDARD.views.contracts,
            fieldOrder: contractOrder,
            sorts: [
              { fieldId: contract.signedDate!, direction: "desc" },
              { fieldId: contract.customerUnit!, direction: "asc" },
            ],
          },
        ],
      },
      participants: {
        name: CUSTOMER_CONTRACT_STANDARD.tables.participants,
        fields: participantFields.map((field) => ({
          ...field,
          ...(field.key === "relatedContracts" ? { config: { targetTableId: ids.contractsTableId, multiple: true } } : {}),
          ...(field.key === "contractCount" ? { config: { relationFieldId: participant.relatedContracts!, aggregation: "count" satisfies RollupAggregation } } : {}),
          ...(field.key === "contractAmountSum" ? { config: { relationFieldId: participant.relatedContracts!, targetFieldId: contract.contractAmount!, aggregation: "sum" satisfies RollupAggregation } } : {}),
        })),
        views: [
          {
            key: "participantAll",
            name: CUSTOMER_CONTRACT_STANDARD.views.participantAll,
            fieldOrder: participantOrder,
            sorts: [
              { fieldId: participant.standardName!, direction: "asc" },
              { fieldId: participant.participantOrder!, direction: "asc" },
            ],
          },
          {
            key: "participantPreview",
            name: CUSTOMER_CONTRACT_STANDARD.views.participantPreview,
            fieldOrder: participantOrder,
            groups: [{ fieldId: participant.standardName!, direction: "asc" }],
            sorts: [{ fieldId: participant.participantOrder!, direction: "asc" }],
          },
          {
            key: "signed",
            name: CUSTOMER_CONTRACT_STANDARD.views.signed,
            fieldOrder: participantOrder,
            filters: [{ fieldId: participant.relatedContracts!, operator: "is_not_empty" }],
            sorts: [
              { fieldId: participant.standardName!, direction: "asc" },
              { fieldId: participant.participantOrder!, direction: "asc" },
            ],
          },
          {
            key: "unsigned",
            name: CUSTOMER_CONTRACT_STANDARD.views.unsigned,
            fieldOrder: participantOrder,
            filters: [{ fieldId: participant.relatedContracts!, operator: "is_empty" }],
            sorts: [
              { fieldId: participant.standardName!, direction: "asc" },
              { fieldId: participant.participantOrder!, direction: "asc" },
            ],
          },
        ],
      },
    },
  };
}
