export const CONTRACT_TABLE_NAME = "客户合同信息总表";
export const CONTRACT_OWNER_FIELD_NAME = "负责人";

const CONTRACT_REQUIRED_FIELD_NAMES = new Set(["合同联系人", "合同金额"]);

export function isContractRequiredField(tableName: string, fieldName: string): boolean {
  return tableName === CONTRACT_TABLE_NAME && CONTRACT_REQUIRED_FIELD_NAMES.has(fieldName);
}

export function isContractRequiredValueBlank(fieldType: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  return (fieldType === "text" || fieldType === "long_text") &&
    typeof value === "string" &&
    value.trim() === "";
}

export function contractRequiredMessage(fieldName: string): string {
  return `${fieldName}不能为空`;
}
