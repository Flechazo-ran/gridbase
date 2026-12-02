import "../config/load-environment";

import { PrismaPg } from "@prisma/adapter-pg";
import type { JsonValue } from "@internal-multitable/shared";

import { PrismaClient, type Prisma } from "../generated/prisma/client";
import { BUSINESS_BOOTSTRAP_TABLES } from "../bootstrap/business-bootstrap.service";
import { normalizeBusinessRelationText } from "./business-relation-matching";
import { applyContractCalculations, type ContractCalculationField } from "../modules/business/standard-management/standard-management.service";

export const INITIAL_DATA_SEED = 20260825;
export const INITIAL_DATA_SOURCE = "INITIAL_20260825";

const standards = [
  "示例标准 工业设备数据接口通用要求", "示例标准 数字化车间信息模型", "示例标准 智能仪表数字铭牌", "示例标准 制造数据字典编制规则", "示例标准 设备远程运维通用要求", "示例标准 工业软件测试方法", "示例标准 生产过程数据采集规范", "示例标准 模块化产线集成要求",
] as const;
const units = [
  "示范自动化研究所", "示范工业大学", "示范星辰智能科技有限公司", "示范理工大学", "示范远航自动化有限公司", "示范青松信息技术有限公司", "示范仪器仪表研究所", "示范北辰网络安全有限公司", "示范云帆数据有限公司", "示范恒信电子有限公司", "示范师范大学", "示范邮电大学", "示范职业技术学院", "示范电力大学", "示范科技大学", "示范信息工程学院", "示范智能制造研究院", "示范电力科学研究院", "示范信息通信研究院", "示范网络研究院有限公司", "示范工业互联网研究院", "示范测控技术研究所", "示范产品质量监督检验研究院", "示范检验检测认证中心", "示范软件评测中心", "示范计量检验检测认证中心", "示范明德精密仪器有限公司", "示范启航控制技术有限公司", "示范海川通信有限公司", "示范金石软件有限公司", "示范长风工业装备有限公司", "示范银河电力有限公司", "示范华光仪表有限公司", "示范天工数字有限公司", "示范博远智联有限公司", "示范鼎新科技有限公司", "示范安盾网络有限公司", "示范凌云热电股份有限公司", "示范锦程石油工程有限公司", "示范新元电气有限公司", "示范卓越测控有限公司", "示范嘉禾智能装备股份有限公司", "示范弘毅信息科技有限公司", "示范和泰电子有限公司", "示范宏图数控有限公司", "示范澄明传感技术有限公司",
] as const;

type Data = Record<string, unknown>;
type Field = { id: string; name: string; options: Array<{ id: string; label: string }> };
type Transaction = Prisma.TransactionClient;

function fieldsByName(fields: Field[]): Map<string, Field> { return new Map(fields.map((field) => [field.name, field])); }
function requireFields(map: Map<string, Field>, names: string[]): void { for (const name of names) if (!map.has(name)) throw new Error(`initial data seed requires field ${name}`); }
function unitType(name: string): string { if (name.includes("大学") || name.includes("学院")) return "高校"; if (name.includes("检验检测认证中心") || name.includes("质量监督检验研究院") || name.includes("软件评测中心")) return "事业单位"; if (name.includes("研究所") || name.includes("研究院")) return "科研院所"; return "企业"; }
function abbreviation(name: string): string { const known: Record<string, string> = { "示范自动化研究所": "示范自动化所", "示范工业大学": "示范工大", "示范邮电大学": "示范邮大", "示范电力大学": "示范电大", "示范信息通信研究院": "示范信通院", "示范星辰智能科技有限公司": "星辰智能" }; return known[name] ?? name.replace(/[（(].*?[）)]/g, "").replace(/有限责任公司|股份有限公司|有限公司|公司|研究院|研究所|大学|学院/g, "").slice(0, 8); }
function contractDate(index: number): string { const start = Date.UTC(2024, 0, 1); const days = Math.floor((Date.UTC(2026, 7, 25) - start) / 86_400_000) + 1; return new Date(start + ((index * 47 + 11) % days) * 86_400_000).toISOString().slice(0, 10); }
function pairsForStandard(standardIndex: number): string[] { return Array.from({ length: 25 }, (_, offset) => units[(standardIndex * 7 + offset * 3) % units.length]!); }
function paymentFor(index: number, amount: number): number { return Math.round(amount * [0, 0.25, 0.5, 0.7, 0.8, 1][index % 6]!); }

async function table(tx: Transaction, name: string) {
  const result = await tx.dataTable.findFirst({ where: { name, deletedAt: null }, select: { id: true, primaryFieldId: true } });
  if (!result?.primaryFieldId) throw new Error(`initial data seed requires initialized table ${name}`);
  return result;
}

async function baselineIsCurrent(tx: Transaction, tables: { contracts: string; standards: string; units: string }): Promise<boolean> {
  const [standardRows, unitRows, contracts, versions, members, attachments] = await Promise.all([
    tx.record.findMany({ where: { tableId: tables.standards, deletedAt: null }, select: { data: true } }), tx.record.findMany({ where: { tableId: tables.units, deletedAt: null }, select: { data: true } }), tx.record.findMany({ where: { tableId: tables.contracts, deletedAt: null }, select: { data: true } }), tx.participantListVersion.count({ where: { isCurrent: true, sourceType: INITIAL_DATA_SOURCE } }), tx.participantListMember.count(), tx.attachment.count(),
  ]);
  if (standardRows.length !== 8 || unitRows.length !== 46 || contracts.length !== 200 || versions !== 8 || members !== 208 || attachments !== 0) return false;
  const fieldIds = await tx.dataField.findMany({ where: { tableId: { in: [tables.standards, tables.units, tables.contracts] }, deletedAt: null, name: { in: ["标准名称", "单位名称", "系统记录标识"] } }, select: { id: true, name: true, tableId: true } });
  const standardField = fieldIds.find((field) => field.tableId === tables.standards && field.name === "标准名称")?.id;
  const unitField = fieldIds.find((field) => field.tableId === tables.units && field.name === "单位名称")?.id;
  const markerField = fieldIds.find((field) => field.tableId === tables.contracts && field.name === "系统记录标识")?.id;
  if (!standardField || !unitField || !markerField) return false;
  const values = (rows: Array<{ data: Prisma.JsonValue }>, id: string) => new Set(rows.map((row) => String((row.data as Data)[id] ?? "")));
  return standards.every((name) => values(standardRows, standardField).has(name)) && units.every((name) => values(unitRows, unitField).has(name)) && contracts.every((row) => String((row.data as Data)[markerField] ?? "").startsWith(`${INITIAL_DATA_SOURCE}-`));
}

async function removeBusinessRows(tx: Transaction, tableIds: string[]): Promise<void> {
  const records = await tx.record.findMany({ where: { tableId: { in: tableIds } }, select: { id: true } });
  const ids = records.map((record) => record.id);
  if (ids.length > 0) {
    const links = await tx.recordAttachment.findMany({ where: { recordId: { in: ids } }, select: { attachmentId: true } });
    await tx.recordRelation.deleteMany({ where: { OR: [{ sourceRecordId: { in: ids } }, { targetRecordId: { in: ids } }] } });
    await tx.recordAttachment.deleteMany({ where: { recordId: { in: ids } } });
    await tx.record.deleteMany({ where: { id: { in: ids } } });
    const attachmentIds = [...new Set(links.map((link) => link.attachmentId))];
    if (attachmentIds.length > 0) await tx.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
  }
  await tx.participantListVersion.deleteMany({});
}

export async function seedInitialData(prisma: PrismaClient): Promise<Record<string, unknown>> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('internal-multitable:initial-data', 0))`;
    const [contractsTable, customersTable, standardManagementTable, standardsTable, unitsTable, importsTable, admin] = await Promise.all([
      table(tx, BUSINESS_BOOTSTRAP_TABLES.contracts), table(tx, BUSINESS_BOOTSTRAP_TABLES.customers), table(tx, BUSINESS_BOOTSTRAP_TABLES.standardManagement), table(tx, BUSINESS_BOOTSTRAP_TABLES.standards), table(tx, BUSINESS_BOOTSTRAP_TABLES.units), table(tx, BUSINESS_BOOTSTRAP_TABLES.participantImports), tx.user.findFirst({ where: { isAdmin: true, status: "active", deletedAt: null }, select: { id: true } }),
    ]);
    if (!admin) throw new Error("initial data seed requires an active administrator");
    const targetTables = { contracts: contractsTable.id, standards: standardsTable.id, units: unitsTable.id };
    if (await baselineIsCurrent(tx, targetTables)) return { status: "PASS", result: "ALREADY_CURRENT", standards: 8, units: 46, contracts: 200, participantVersions: 8, participantMembers: 208, attachments: 0 };
    await removeBusinessRows(tx, [contractsTable.id, customersTable.id, standardManagementTable.id, standardsTable.id, unitsTable.id, importsTable.id]);

    const [standardFieldsRaw, unitFieldsRaw, contractFieldsRaw] = await Promise.all([
      tx.dataField.findMany({ where: { tableId: standardsTable.id, deletedAt: null }, include: { options: { where: { deletedAt: null } } } }),
      tx.dataField.findMany({ where: { tableId: unitsTable.id, deletedAt: null }, include: { options: { where: { deletedAt: null } } } }),
      tx.dataField.findMany({ where: { tableId: contractsTable.id, deletedAt: null }, include: { options: { where: { deletedAt: null } } } }),
    ]);
    const standardFields = fieldsByName(standardFieldsRaw as Field[]); const unitFields = fieldsByName(unitFieldsRaw as Field[]); const contractFields = fieldsByName(contractFieldsRaw as Field[]);
    requireFields(standardFields, ["标准名称", "标准编号", "标准类型", "标准状态", "备注"]);
    requireFields(unitFields, ["单位名称", "单位简称", "单位类型", "联系人", "联系方式", "备注"]);
    requireFields(contractFields, ["客户单位", "标准名称", "签约日期", "合同联系人", "负责人", "电话", "邮箱", "合同金额", "累计到账金额", "剩余应收", "付款状态", "备注", "系统记录标识"]);
    const standardStatus = standardFields.get("标准状态")!.options.find((option) => option.label === "在编")?.id;
    const types = new Map(unitFields.get("单位类型")!.options.map((option) => [option.label, option.id])); const owners = contractFields.get("负责人")!.options.map((option) => option.id);
    if (!standardStatus || owners.length === 0 || ["企业", "高校", "科研院所", "事业单位"].some((label) => !types.has(label))) throw new Error("initial data seed requires current bootstrap options");
    const standardPrimaryFieldId = standardsTable.primaryFieldId!;
    const unitPrimaryFieldId = unitsTable.primaryFieldId!;

    const standardRows = new Map<string, string>();
    for (const [index, name] of standards.entries()) {
      const row = await tx.record.create({ data: { tableId: standardsTable.id, createdById: admin.id, updatedById: admin.id, data: { [standardPrimaryFieldId]: name, [standardFields.get("标准编号")!.id]: `DEMO-STD-${String(index + 1).padStart(3, "0")}`, [standardFields.get("标准类型")!.id]: "国家标准", [standardFields.get("标准状态")!.id]: standardStatus, [standardFields.get("备注")!.id]: "交付演示标准数据。" } as Prisma.InputJsonObject } });
      standardRows.set(name, row.id);
    }
    const unitRows = new Map<string, string>();
    for (const [index, name] of units.entries()) {
      const row = await tx.record.create({ data: { tableId: unitsTable.id, createdById: admin.id, updatedById: admin.id, data: { [unitPrimaryFieldId]: name, [unitFields.get("单位简称")!.id]: abbreviation(name), [unitFields.get("单位类型")!.id]: types.get(unitType(name)), [unitFields.get("联系人")!.id]: `测试联系人${String(index + 1).padStart(3, "0")}`, [unitFields.get("联系方式")!.id]: `1380000${String(index + 1).padStart(4, "0")}`, [unitFields.get("备注")!.id]: index % 3 === 0 ? `交付演示数据 ${String(index + 1).padStart(3, "0")}` : "" } as Prisma.InputJsonObject } });
      unitRows.set(name, row.id);
    }

    const amounts = [20_000, 30_000, 50_000, 60_000, 80_000, 100_000, 120_000, 150_000, 180_000, 200_000, 250_000, 300_000, 500_000];
    const relations: Array<{ sourceRecordId: string; sourceFieldId: string; targetRecordId: string; position: number }> = []; const contracted = new Set<string>(); let index = 0;
    for (const [standardIndex, standardName] of standards.entries()) for (const unitName of pairsForStandard(standardIndex)) {
      const amount = amounts[(index * 5 + standardIndex) % amounts.length]!;
      const data: Data = { [contractFields.get("签约日期")!.id]: contractDate(index), [contractFields.get("合同联系人")!.id]: `测试联系人${String(index + 1).padStart(3, "0")}`, [contractFields.get("负责人")!.id]: owners[index % owners.length], [contractFields.get("电话")!.id]: `1380000${String(index + 1).padStart(4, "0")}`, [contractFields.get("邮箱")!.id]: `contact${String(index + 1).padStart(3, "0")}@example.com`, [contractFields.get("合同金额")!.id]: amount, [contractFields.get("累计到账金额")!.id]: paymentFor(index, amount), [contractFields.get("备注")!.id]: index % 10 < 3 ? `交付演示数据 ${String(index + 1).padStart(3, "0")}` : "", [contractFields.get("系统记录标识")!.id]: `${INITIAL_DATA_SOURCE}-${String(index + 1).padStart(3, "0")}` };
      const calculated = applyContractCalculations(BUSINESS_BOOTSTRAP_TABLES.contracts, contractFieldsRaw as unknown as ContractCalculationField[], data as Record<string, JsonValue>);
      const row = await tx.record.create({ data: { tableId: contractsTable.id, createdById: admin.id, updatedById: admin.id, data: calculated as Prisma.InputJsonObject } });
      relations.push({ sourceRecordId: row.id, sourceFieldId: contractFields.get("客户单位")!.id, targetRecordId: unitRows.get(unitName)!, position: 0 }, { sourceRecordId: row.id, sourceFieldId: contractFields.get("标准名称")!.id, targetRecordId: standardRows.get(standardName)!, position: 0 });
      contracted.add(`${standardName}\u0000${unitName}`); index += 1;
    }
    await tx.recordRelation.createMany({ data: relations });
    let participantMembers = 0;
    for (const [standardIndex, standardName] of standards.entries()) {
      const contractUnits = pairsForStandard(standardIndex); const excluded = new Set(contractUnits.slice(standardIndex % 5, standardIndex % 5 + 4));
      const participants = [...contractUnits.filter((name) => !excluded.has(name)), ...units.filter((name) => !contractUnits.includes(name)).slice(standardIndex * 2, standardIndex * 2 + 5)];
      const version = await tx.participantListVersion.create({ data: { standardId: standardRows.get(standardName)!, version: 1, isCurrent: true, sourceType: INITIAL_DATA_SOURCE, rawText: participants.join("\n"), importedById: admin.id } });
      await tx.participantListMember.createMany({ data: participants.map((name, order) => ({ versionId: version.id, participantName: name, participantKey: normalizeBusinessRelationText(name), originalOrder: order + 1 })) }); participantMembers += participants.length;
    }
    const participantVersions = await tx.participantListVersion.findMany({ where: { isCurrent: true }, include: { standard: { select: { data: true } }, members: true } }); const participantSet = new Set<string>();
    for (const version of participantVersions) { const name = String((version.standard.data as Data)[standardPrimaryFieldId] ?? ""); for (const member of version.members) participantSet.add(`${name}\u0000${member.participantName}`); }
    let signedAndParticipating = 0; let signedWithoutParticipation = 0; let participatingWithoutContract = 0;
    for (const pair of contracted) {
      if (participantSet.has(pair)) signedAndParticipating += 1;
      else signedWithoutParticipation += 1;
    }
    for (const pair of participantSet) if (!contracted.has(pair)) participatingWithoutContract += 1;
    if (!signedAndParticipating || !signedWithoutParticipation || !participatingWithoutContract) throw new Error("initial data seed did not produce all participation states");
    return { status: "PASS", result: "CREATED", standards: 8, units: 46, contracts: 200, participantVersions: 8, participantMembers, recordRelations: relations.length, attachments: 0, signedAndParticipating, participatingWithoutContract, signedWithoutParticipation };
  }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 180_000 });
}

async function main(): Promise<void> {
  if ((process.argv[2] ?? "execute") !== "execute") throw new Error("usage: initial-data-seed execute");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try { console.log(JSON.stringify(await seedInitialData(prisma), null, 2)); } finally { await prisma.$disconnect(); }
}
const invokedScript = process.argv[1] ?? "";
if (invokedScript.endsWith("/initial-data-seed.ts") || invokedScript.endsWith("/initial-data-seed.js")) {
  void main().catch((error: unknown) => { console.error(JSON.stringify({ status: "FAIL", message: error instanceof Error ? error.message : String(error) }, null, 2)); process.exitCode = 1; });
}
