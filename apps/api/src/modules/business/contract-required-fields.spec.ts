import {
  contractRequiredMessage,
  isContractRequiredField,
  isContractRequiredValueBlank,
} from "./contract-required-fields";

describe("contract required fields", () => {
  it("only applies the contact and amount rule to the contract table", () => {
    expect(isContractRequiredField("客户合同信息总表", "合同联系人")).toBe(true);
    expect(isContractRequiredField("客户合同信息总表", "合同金额")).toBe(true);
    expect(isContractRequiredField("客户合同信息总表", "电话")).toBe(false);
    expect(isContractRequiredField("标准管理表", "合同金额")).toBe(false);
  });

  it("treats blank contact text as empty while keeping zero amount", () => {
    expect(isContractRequiredValueBlank("text", null)).toBe(true);
    expect(isContractRequiredValueBlank("text", "   ")).toBe(true);
    expect(isContractRequiredValueBlank("text", "张三")).toBe(false);
    expect(isContractRequiredValueBlank("currency", 0)).toBe(false);
    expect(contractRequiredMessage("合同金额")).toBe("合同金额不能为空");
  });
});
