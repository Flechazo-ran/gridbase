import { ApiException } from "../../../common/api.exception";
import { StandardManagementService, reconcileParticipantUnitIds, summarizeParticipantStatuses } from "./standard-management.service";

const option = (id: string, label: string) => ({ id, label, deletedAt: null });
const field = (id: string, name: string, options: Array<ReturnType<typeof option>> = []) => ({ id, name, options });

describe("StandardManagementService", () => {
  it("reconciles all three participant and contract states strictly by IDs", () => {
    expect(reconcileParticipantUnitIds(["a", "b", "a"], ["a", "c", "c"])).toEqual({
      signedParticipantIds: ["a"],
      unsignedParticipantIds: ["b"],
      contractWithoutParticipantIds: ["c"],
    });
    expect(reconcileParticipantUnitIds(["a"], [])).toEqual({
      signedParticipantIds: [],
      unsignedParticipantIds: ["a"],
      contractWithoutParticipantIds: [],
    });
  });

  it("counts participant statuses from independent names and deduplicates contract units", () => {
    expect(summarizeParticipantStatuses(
      ["名单单位 A", "名单单位 B", "名单单位 A"],
      ["名单单位 A", "名单单位 A", "名单外单位 C"],
    )).toEqual({
      participantCount: 2,
      signedParticipantCount: 1,
      unsignedParticipantCount: 1,
      contractOnlyCount: 1,
    });
  });

  it("uses the persisted participant name when an older stored key differs", () => {
    expect(summarizeParticipantStatuses(["A B"], ["a b"])).toEqual({
      participantCount: 1,
      signedParticipantCount: 1,
      unsignedParticipantCount: 0,
      contractOnlyCount: 0,
    });
  });

  const prisma = {
    $executeRaw: jest.fn(),
    dataTable: { findFirst: jest.fn() },
    dataField: { findMany: jest.fn(), findFirst: jest.fn() },
    record: { findMany: jest.fn() },
    recordRelation: { count: jest.fn(), findMany: jest.fn() },
    participantListMember: { count: jest.fn() },
    participantListVersion: { count: jest.fn(), findMany: jest.fn() },
  };
  const permissions = { requireView: jest.fn(), canViewTable: jest.fn().mockResolvedValue(true) };
  let service: StandardManagementService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.participantListMember.count.mockResolvedValue(0);
    prisma.participantListVersion.count.mockResolvedValue(0);
    service = new StandardManagementService(prisma as never, permissions as never);
  });

  it("always rejects independent derived-table writes, including admin paths", () => {
    for (const name of ["客户管理表", "合同管理表"]) {
      expect(() => service.assertMutableTableName(name)).toThrow(ApiException);
    }
    expect(() => service.assertMutableTableName("客户合同信息总表")).not.toThrow();
  });

  it("keeps business order inside equal groups and places blank sequence values last", () => {
    const sortable = service as unknown as {
      applySort: (rows: unknown[], fields: unknown[], sorts: unknown[]) => Array<{ id: string }>;
    };
    const rows = [
      { id: "official-2", data: { standard: "s1", order: 2 }, relationDisplay: {} },
      { id: "official-1", data: { standard: "s1", order: 1 }, relationDisplay: {} },
      { id: "contract-only", data: { standard: "s1", order: null }, relationDisplay: {} },
    ];
    const fields = [
      { id: "standard", name: "标准名称", fieldType: "text", options: [] },
      { id: "order", name: "原始参编顺序", fieldType: "number", options: [] },
    ];

    expect(sortable.applySort(rows, fields, [{ fieldId: "standard", direction: "asc" }]).map((row) => row.id))
      .toEqual(["official-2", "official-1", "contract-only"]);
    expect(sortable.applySort(rows, fields, [{ fieldId: "order", direction: "asc" }]).map((row) => row.id))
      .toEqual(["official-1", "official-2", "contract-only"]);
  });

  it("sorts groups by their aggregate instead of sorting detail rows", () => {
    const sortable = service as unknown as {
      applySort: (rows: unknown[], fields: unknown[], groups: unknown[], sorts: unknown[], tableName: string, aggregateSort?: unknown) => Array<{ id: string }>;
    };
    const rows = [
      { id: "shanghai-1", data: { customer: "shanghai", amount: 60_000 }, relationDisplay: {} },
      { id: "baidu", data: { customer: "baidu", amount: 340_000 }, relationDisplay: {} },
      { id: "shanghai-2", data: { customer: "shanghai", amount: 40_000 }, relationDisplay: {} },
      { id: "kaos", data: { customer: "kaos", amount: 500_000 }, relationDisplay: {} },
      { id: "china-standard", data: { customer: "china-standard", amount: 760_000 }, relationDisplay: {} },
      { id: "unit-80-a", data: { customer: "unit-80-a", amount: 80_000 }, relationDisplay: {} },
      { id: "unit-80-b", data: { customer: "unit-80-b", amount: 80_000 }, relationDisplay: {} },
      { id: "unit-60", data: { customer: "unit-60", amount: 60_000 }, relationDisplay: {} },
    ];
    const fields = [
      { id: "customer", name: "客户单位", fieldType: "text", options: [] },
      { id: "amount", name: "合同金额", fieldType: "currency", options: [] },
    ];

    const sort = (tableName: "客户管理表" | "合同管理表", direction: "asc" | "desc") => sortable.applySort(
      rows,
      fields,
      [{ fieldId: "customer", direction: "asc" }],
      [],
      tableName,
      { field: "contractAmount", aggregation: "sum", direction },
    ).map((row) => row.id);

    expect(sort("客户管理表", "desc")).toEqual([
      "china-standard",
      "kaos",
      "baidu",
      "shanghai-1",
      "shanghai-2",
      "unit-80-a",
      "unit-80-b",
      "unit-60",
    ]);
    expect(sort("客户管理表", "asc")).toEqual([
      "unit-60",
      "unit-80-a",
      "unit-80-b",
      "shanghai-1",
      "shanghai-2",
      "baidu",
      "kaos",
      "china-standard",
    ]);
    expect(sort("合同管理表", "desc")).toEqual([
      "china-standard",
      "kaos",
      "baidu",
      "shanghai-1",
      "shanghai-2",
      "unit-80-a",
      "unit-80-b",
      "unit-60",
    ]);
  });

  it("maps editable derived fields back to the contract fact and rejects computed fields", async () => {
    prisma.dataTable.findFirst
      .mockResolvedValueOnce({ id: "customers", name: "客户管理表" })
      .mockResolvedValueOnce({ id: "facts", name: "客户合同信息总表" });
    prisma.dataField.findFirst
      .mockResolvedValueOnce({ name: "已支付金额" })
      .mockResolvedValueOnce({ id: "received-source" });
    await expect(service.resolveDerivedCellMutation("customers", "received-derived")).resolves.toEqual({
      sourceTableId: "facts",
      sourceFieldId: "received-source",
    });

    prisma.dataTable.findFirst.mockResolvedValueOnce({ id: "customers", name: "客户管理表" });
    prisma.dataField.findFirst.mockResolvedValueOnce({ name: "未支付金额" });
    await expect(service.resolveDerivedCellMutation("customers", "remaining-derived")).rejects.toMatchObject({
      response: expect.objectContaining({ code: "DERIVED_FIELD_READ_ONLY" }),
    });
  });

  it("maps a derived owner cell back to the same contract fact", async () => {
    prisma.dataTable.findFirst
      .mockResolvedValueOnce({ id: "customers", name: "客户管理表" })
      .mockResolvedValueOnce({ id: "facts", name: "客户合同信息总表" });
    prisma.dataField.findFirst
      .mockResolvedValueOnce({ name: "负责人" })
      .mockResolvedValueOnce({ id: "owner-source" });

    await expect(service.resolveDerivedCellMutation("customers", "owner-derived")).resolves.toEqual({
      sourceTableId: "facts",
      sourceFieldId: "owner-source",
    });
  });

  it.each([
    [100_000, 0, 100_000, "unpaid"],
    [100_000, 20_000, 80_000, "partial"],
    [100_000, 100_000, 0, "paid"],
  ])("derives remaining receivable and payment status", (amount, received, remaining, expectedStatus) => {
    const fields = [
      field("amount", "合同金额"), field("received", "累计到账金额"), field("remaining", "剩余应收"),
      field("status", "付款状态", [option("unpaid", "未付款"), option("partial", "部分付款"), option("paid", "已付清")]),
      field("internal", "系统记录标识"),
    ];
    const result = service.applyContractCalculations("客户合同信息总表", fields as never, { amount, received });
    expect(result.remaining).toBe(remaining);
    expect(result.status).toBe(expectedStatus);
    expect(result.internal).toMatch(/^HT-/);
  });

  it("rejects a received amount that exceeds the contract amount", () => {
    const fields = [
      field("amount", "合同金额"), field("received", "累计到账金额"), field("remaining", "剩余应收"),
      field("status", "付款状态", [option("unpaid", "未付款"), option("partial", "部分付款"), option("paid", "已付清")]),
    ];
    expect(() => service.applyContractCalculations("客户合同信息总表", fields as never, { amount: 100_000, received: 120_000 }))
      .toThrow(ApiException);
  });

  it("blocks deleting a unit with separate contract and participation counts", async () => {
    prisma.recordRelation.count.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    await expect(service.assertRecordDeleteAllowed("record", "单位信息库", prisma as never)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "REFERENCED_MASTER_RECORD",
        message: "该单位已被 2 条合同或 3 个当前业务关系引用，无法直接删除",
        details: expect.objectContaining({ contractReferences: 2, participantReferences: 3 }),
      }),
    });
  });

  it("blocks a referenced standard but does not treat import history as an active reference", async () => {
    prisma.recordRelation.count.mockResolvedValueOnce(1).mockResolvedValueOnce(4);
    await expect(service.assertRecordDeleteAllowed("record", "标准库", prisma as never)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: "REFERENCED_MASTER_RECORD",
        details: expect.objectContaining({ contractReferences: 1, participantReferences: 4 }),
      }),
    });
  });

  it("rejects normalized unit-name conflicts across existing, batch, and update writes", async () => {
    const fields = [field("name", "单位名称")];
    prisma.record.findMany.mockResolvedValueOnce([{ id: "existing", data: { name: "Ａ公司" } }]);
    await expect(service.assertUnitIdentityUnique(
      "单位信息库",
      "units",
      fields as never,
      [{ data: { name: "A公司" } }],
      prisma as never,
    )).rejects.toMatchObject({ response: expect.objectContaining({ code: "UNIQUE_FIELD_CONFLICT" }) });

    prisma.record.findMany.mockResolvedValueOnce([]);
    await expect(service.assertUnitIdentityUnique(
      "单位信息库",
      "units",
      fields as never,
      [{ data: { name: "Ａ公司" } }, { data: { name: "A公司" } }],
      prisma as never,
    )).rejects.toMatchObject({ response: expect.objectContaining({ code: "UNIQUE_FIELD_CONFLICT" }) });

    prisma.record.findMany.mockResolvedValueOnce([{ id: "self", data: { name: "A公司" } }]);
    await expect(service.assertUnitIdentityUnique(
      "单位信息库",
      "units",
      fields as never,
      [{ recordId: "self", data: { name: "Ａ公司" } }],
      prisma as never,
    )).resolves.toBeUndefined();
    expect(prisma.record.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { notIn: ["self"] } }),
    }));
  });

  it("projects one derived row per contract fact without storing a mirror", async () => {
    prisma.dataTable.findFirst
      .mockResolvedValueOnce({ id: "customers", name: "客户管理表" })
      .mockResolvedValueOnce({ id: "facts" });
    prisma.dataField.findMany
      .mockResolvedValueOnce([
        { id: "dc", name: "客户单位", fieldType: "relation", options: [] },
        { id: "ds", name: "标准名称", fieldType: "relation", options: [] },
        { id: "owner-target", name: "负责人", fieldType: "single_select", options: [] },
        { id: "total", name: "合同金额", fieldType: "currency", options: [] },
        { id: "received-total", name: "已支付金额", fieldType: "currency", options: [] },
        { id: "remaining-total", name: "未支付金额", fieldType: "currency", options: [] },
        { id: "latest", name: "签订时间", fieldType: "date", options: [] },
        { id: "participant-status", name: "参编状态", fieldType: "single_select", options: [option("missing", "已签合同但未列入参编名单")] },
        { id: "derived-attachments", name: "附件", fieldType: "attachment", options: [] },
        { id: "notes-target", name: "备注", fieldType: "long_text", options: [] },
      ])
      .mockResolvedValueOnce([
        { id: "unit", name: "客户单位", fieldType: "relation", config: { targetTableId: "units", multiple: false }, options: [] },
        { id: "standard", name: "标准名称", fieldType: "relation", config: { targetTableId: "standards", multiple: false }, options: [] },
        { id: "owner-source", name: "负责人", fieldType: "single_select", config: {}, options: [option("owner-a", "负责人甲")] },
        { id: "amount", name: "合同金额", fieldType: "currency", config: {}, options: [] },
        { id: "received", name: "累计到账金额", fieldType: "currency", config: {}, options: [] },
        { id: "remaining", name: "剩余应收", fieldType: "currency", config: {}, options: [] },
        { id: "date", name: "签约日期", fieldType: "date", config: {}, options: [] },
        { id: "source-attachments", name: "附件", fieldType: "attachment", config: {}, options: [] },
        { id: "notes", name: "备注", fieldType: "long_text", config: {}, options: [] },
      ]);
    prisma.record.findMany.mockResolvedValue([
      { id: "c1", data: { "owner-source": "owner-a", amount: 100, received: 40, remaining: 60, date: "2026-01-01", notes: "一" }, version: 1n, createdById: null, updatedById: null, createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-01") },
      { id: "c2", data: { amount: 150, received: 100, remaining: 50, date: "2026-02-01", notes: "二" }, version: 1n, createdById: null, updatedById: null, createdAt: new Date("2026-02-01"), updatedAt: new Date("2026-02-01") },
    ]);
    const target = (id: string, label: string, tableId: string, shortName?: string) => ({
      id, data: { primary: label, ...(shortName ? { short: shortName } : {}) }, deletedAt: null,
      table: {
        id: tableId,
        primaryFieldId: "primary",
        primaryField: { id: "primary" },
        fields: shortName ? [{ id: "short", name: "单位简称" }] : [],
      },
    });
    prisma.recordRelation.findMany.mockResolvedValue([
      { id: "e1", sourceRecordId: "c1", sourceFieldId: "unit", targetRecordId: "u1", targetRecord: target("u1", "客户 A", "units", "客户简称") },
      { id: "e2", sourceRecordId: "c2", sourceFieldId: "unit", targetRecordId: "u1", targetRecord: target("u1", "客户 A", "units", "客户简称") },
      { id: "e3", sourceRecordId: "c1", sourceFieldId: "standard", targetRecordId: "s1", targetRecord: target("s1", "标准一", "standards") },
      { id: "e4", sourceRecordId: "c2", sourceFieldId: "standard", targetRecordId: "s2", targetRecord: target("s2", "标准二", "standards") },
    ]);
    prisma.dataField.findFirst.mockResolvedValue(null);

    const attachments = { materialize: jest.fn() };
    permissions.canViewTable.mockImplementation(async (_userId, tableId) => tableId !== "facts");
    service = new StandardManagementService(prisma as never, permissions as never, attachments as never);
    const response = await service.queryDerived(
      "customers",
      { limit: 200, offset: 0, search: "客户简称" },
      { id: "viewer", isAdmin: false } as never,
    );
    expect(response?.total).toBe(2);
    expect(response?.items.map((item) => item.id)).toEqual(["c1", "c2"]);
    expect(response?.items[0]?.data).toMatchObject({ dc: "u1", ds: "s1", "owner-target": "owner-a", total: 100, "received-total": 40, "remaining-total": 60, latest: "2026-01-01", "participant-status": "missing", "notes-target": "一" });
    expect(response?.items[1]?.data).toMatchObject({ dc: "u1", ds: "s2", total: 150, "received-total": 100, "remaining-total": 50, latest: "2026-02-01", "participant-status": "missing", "notes-target": "二" });
    expect(response?.items[0]?.sourceContracts).toEqual([{ recordId: "c1", version: 1 }]);
    expect(response?.items[1]?.sourceContracts).toEqual([{ recordId: "c2", version: 1 }]);
    expect(response?.items[0]?.data["derived-attachments"]).toEqual([]);
    expect(attachments.materialize).not.toHaveBeenCalled();
  });
});
