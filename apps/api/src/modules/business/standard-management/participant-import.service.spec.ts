import { ParticipantImportService } from "./participant-import.service";

const ids = {
  standards: "standards",
  imports: "imports",
  standard: "standard-1",
  standardName: "standard-name",
  importName: "import-name",
  importStandard: "import-standard",
  rawText: "raw-text",
  status: "status",
  batch: "batch",
  generated: "generated",
  notes: "notes",
};

interface HarnessOptions {
  members?: Array<{ participantName: string; participantKey: string; originalOrder: number | null }>;
  actorAdmin?: boolean;
  permissions?: Record<string, string>;
}

function createHarness(options: HarnessOptions = {}) {
  const memberRows: Array<{ versionId: string; participantName: string; participantKey: string; originalOrder: number | null }> = [];
  const versions: Array<{ id: string; standardId: string; version: number; isCurrent: boolean; sourceType: string; importedAt: Date }> = [];
  if (options.members) {
    versions.push({ id: "version-1", standardId: ids.standard, version: 1, isCurrent: true, sourceType: "paste", importedAt: new Date("2026-08-21T00:00:00Z") });
    memberRows.push(...options.members.map((member) => ({ versionId: "version-1", ...member })));
  }
  const importRows: Array<{ id: string; data: Record<string, unknown> }> = [];
  const historyEdges: Array<{ sourceRecordId: string; targetRecordId: string }> = [];
  const tables = [
    { id: ids.standards, name: "标准库", primaryFieldId: ids.standardName },
    { id: ids.imports, name: "参编名单导入表", primaryFieldId: ids.importName },
  ];
  const fields = [
    { id: ids.standardName, tableId: ids.standards, name: "标准名称", fieldType: "text", config: {} },
    { id: ids.importName, tableId: ids.imports, name: "导入任务", fieldType: "text", config: {} },
    { id: ids.importStandard, tableId: ids.imports, name: "标准名称", fieldType: "relation", config: { targetTableId: ids.standards, multiple: false } },
    { id: ids.rawText, tableId: ids.imports, name: "原始参编单位名单", fieldType: "long_text", config: {} },
    { id: ids.status, tableId: ids.imports, name: "处理状态", fieldType: "single_select", config: {} },
    { id: ids.batch, tableId: ids.imports, name: "导入批次号", fieldType: "number", config: {} },
    { id: ids.generated, tableId: ids.imports, name: "生成记录数", fieldType: "number", config: {} },
    { id: ids.notes, tableId: ids.imports, name: "处理说明", fieldType: "long_text", config: {} },
  ];
  const transaction = {
    dataTable: { findMany: jest.fn().mockResolvedValue(tables) },
    dataField: { findMany: jest.fn().mockResolvedValue(fields) },
    record: {
      findFirst: jest.fn().mockResolvedValue({ id: ids.standard, data: { [ids.standardName]: "测试标准" } }),
      findMany: jest.fn(async ({ where }: { where: { tableId: string } }) => where.tableId === ids.imports ? importRows : []),
      create: jest.fn(async ({ data }: { data: { id: string; tableId: string; data: Record<string, unknown> } }) => {
        importRows.push({ id: data.id, data: data.data });
        return data;
      }),
    },
    recordRelation: {
      create: jest.fn(async ({ data }: { data: { sourceRecordId: string; targetRecordId: string } }) => {
        historyEdges.push(data);
        return data;
      }),
    },
    participantListVersion: {
      findFirst: jest.fn(async ({ where }: { where: { standardId: string; isCurrent: boolean } }) => {
        const row = versions.find((version) => version.standardId === where.standardId && version.isCurrent === where.isCurrent);
        return row ? { ...row, importedBy: { displayName: "管理员" }, members: memberRows.filter((member) => member.versionId === row.id) } : null;
      }),
      create: jest.fn(async ({ data }: { data: { standardId: string; version: number; isCurrent: boolean; sourceType: string } }) => {
        const row = { id: `version-${data.version}`, ...data, importedAt: new Date("2026-08-21T00:00:00Z") };
        versions.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: { where: { standardId: string; isCurrent: boolean }; data: { isCurrent: boolean } }) => {
        versions.filter((version) => version.standardId === where.standardId && version.isCurrent === where.isCurrent).forEach((version) => { version.isCurrent = data.isCurrent; });
        return { count: 1 };
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: { isCurrent: boolean } }) => {
        const row = versions.find((version) => version.id === where.id)!;
        row.isCurrent = data.isCurrent;
        return row;
      }),
    },
    participantListMember: {
      createMany: jest.fn(async ({ data }: { data: Array<{ versionId: string; participantName: string; participantKey: string; originalOrder: number | null }> }) => {
        memberRows.push(...data);
        return { count: data.length };
      }),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ isAdmin: options.actorAdmin ?? true }) },
    tablePermission: { findMany: jest.fn().mockResolvedValue(Object.entries(options.permissions ?? {}).map(([tableId, permission]) => ({ tableId, permission }))) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const prisma = {
    ...transaction,
    $transaction: jest.fn((callback: (client: typeof transaction) => Promise<unknown>) => callback(transaction)),
  };
  return {
    service: new ParticipantImportService(prisma as never, { canViewTable: jest.fn().mockResolvedValue(true) } as never),
    transaction,
    memberRows,
    versions,
    importRows,
    historyEdges,
  };
}

const admin = { id: "admin", isAdmin: true } as never;
const context = { actorUserId: "admin", ipAddress: "127.0.0.1" };

describe("ParticipantImportService", () => {
  it("previews names independently from the customer-unit library", async () => {
    const { service } = createHarness();
    const result = await service.preview({ standardId: ids.standard, rawText: "示范科技有限公司、示范大学、示范科技有限公司" }, admin);

    expect(result).toMatchObject({ parsedCount: 2, newParticipantCount: 2, duplicateInputCount: 1, alreadyParticipantCount: 0 });
    expect(result.items.map((item) => [item.cleanedName, item.status, item.originalOrder])).toEqual([
      ["示范科技有限公司", "NEW_PARTICIPANT", 1],
      ["示范大学", "NEW_PARTICIPANT", 2],
      ["示范科技有限公司", "DUPLICATE_INPUT", null],
    ]);
  });

  it("commits a versioned name list without creating customer-unit records", async () => {
    const harness = createHarness();
    const result = await harness.service.commit({ standardId: ids.standard, rawText: "示范科技有限公司、示范大学、示范科技有限公司", expectedCurrentVersion: 0 }, admin, context);

    expect(result).toMatchObject({ version: 1, participantNames: ["示范科技有限公司", "示范大学"], addedParticipantCount: 2, duplicateInputCount: 1 });
    expect(harness.memberRows).toEqual([
      { versionId: "version-1", participantName: "示范科技有限公司", participantKey: "示范科技有限公司", originalOrder: 1 },
      { versionId: "version-1", participantName: "示范大学", participantKey: "示范大学", originalOrder: 2 },
    ]);
    expect(harness.transaction.record.create).toHaveBeenCalledTimes(1);
    expect(harness.transaction.record.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tableId: ids.imports }) }));
    expect(harness.historyEdges).toHaveLength(1);
  });

  it("creates a full replacement version and reports removed names", async () => {
    const harness = createHarness({ members: [
      { participantName: "单位A", participantKey: "单位a", originalOrder: 1 },
      { participantName: "单位B", participantKey: "单位b", originalOrder: 2 },
    ] });
    const result = await harness.service.commit({ standardId: ids.standard, rawText: "单位B、单位C", expectedCurrentVersion: 1 }, admin, context);

    expect(result).toMatchObject({ version: 2, addedParticipantCount: 1, removedParticipantCount: 1, alreadyParticipantCount: 1 });
    expect(harness.memberRows.filter((member) => member.versionId === "version-2")).toEqual([
      { versionId: "version-2", participantName: "单位B", participantKey: "单位b", originalOrder: 1 },
      { versionId: "version-2", participantName: "单位C", participantKey: "单位c", originalOrder: 2 },
    ]);
  });

  it("matches an existing list member by its name when the stored index uses an older normalizer", async () => {
    const { service } = createHarness({ members: [{ participantName: "A B", participantKey: "ab", originalOrder: 1 }] });
    const result = await service.preview({ standardId: ids.standard, rawText: "a b" }, admin);

    expect(result).toMatchObject({ parsedCount: 1, newParticipantCount: 0, alreadyParticipantCount: 1 });
    expect(result.items[0]).toMatchObject({ status: "ALREADY_PARTICIPANT", originalOrder: 1 });
  });

  it("rejects a stale version without writing a new name-list version", async () => {
    const harness = createHarness({ members: [{ participantName: "单位A", participantKey: "单位a", originalOrder: 1 }] });
    await expect(harness.service.commit({ standardId: ids.standard, rawText: "单位A", expectedCurrentVersion: 0 }, admin, context)).rejects.toMatchObject({
      response: expect.objectContaining({ code: "PARTICIPANT_LIST_VERSION_CONFLICT" }),
    });
    expect(harness.versions).toHaveLength(1);
    expect(harness.importRows).toHaveLength(0);
  });

  it("requires only import-table and standard-table edit permissions", async () => {
    const harness = createHarness({ actorAdmin: false, permissions: { [ids.imports]: "edit", [ids.standards]: "edit" } });
    await expect(harness.service.commit({ standardId: ids.standard, rawText: "独立参编单位", expectedCurrentVersion: 0 }, { id: "editor", isAdmin: false } as never, { ...context, actorUserId: "editor" })).resolves.toMatchObject({ version: 1 });
    expect(harness.transaction.record.create).toHaveBeenCalledTimes(1);
  });
});
