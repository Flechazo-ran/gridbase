import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Permission acceptance browser fixture environment: ${name}`);
  return value;
}

const databaseUrl = required("DATABASE_URL");
const username = required("PERMISSIONS_E2E_USER_USERNAME");
const password = required("PERMISSIONS_E2E_USER_PASSWORD");
const tableAName = required("PERMISSIONS_E2E_TABLE_A_NAME");
const tableBName = required("PERMISSIONS_E2E_TABLE_B_NAME");
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

async function createTable(
  createdById: string,
  name: string,
  position: number,
  value: string,
): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    const table = await transaction.dataTable.create({
      data: { name, position, createdById },
    });
    const field = await transaction.dataField.create({
      data: {
        tableId: table.id,
        name: "名称",
        fieldType: "text",
        position: 0,
        config: {},
      },
    });
    await transaction.dataTable.update({
      where: { id: table.id },
      data: { primaryFieldId: field.id },
    });
    await transaction.view.create({
      data: {
        tableId: table.id,
        name: "全部记录",
        type: "grid",
        position: 0,
        config: {
          filterConjunction: "all",
          hiddenFieldIds: [],
          fieldOrder: [],
          columnWidths: {},
          frozenFieldIds: [],
        },
        createdById,
      },
    });
    await transaction.record.create({
      data: { tableId: table.id, data: { [field.id]: value }, createdById },
    });
  });
}

async function main(): Promise<void> {
  await prisma.$connect();
  try {
    const admin = await prisma.user.findFirstOrThrow({
      where: { username: "admin", isAdmin: true, status: "active", deletedAt: null },
      select: { id: true },
    });
    const user = await prisma.user.create({
      data: {
        username,
        displayName: "Permission acceptance Browser User",
        passwordHash: await hashPassword(password),
        status: "active",
        mustChangePassword: false,
      },
    });
    await createTable(admin.id, tableAName, 0, "permissions-browser-base-a");
    await createTable(admin.id, tableBName, 1, "permissions-browser-base-b");
    const tables = await prisma.dataTable.findMany({
      where: { name: { in: [tableAName, tableBName] }, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { position: "asc" },
    });
    const tableA = tables.find((table) => table.name === tableAName);
    const tableB = tables.find((table) => table.name === tableBName);
    if (!tableA || !tableB) throw new Error("Browser fixture tables were not created");
    await prisma.tablePermission.createMany({
      data: [
        { userId: user.id, tableId: tableA.id, permission: "view" },
        { userId: user.id, tableId: tableB.id, permission: "edit" },
      ],
    });
    console.log(`Permission acceptance browser fixtures ready for ${username}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Permission acceptance browser fixture setup failed");
  process.exitCode = 1;
});
