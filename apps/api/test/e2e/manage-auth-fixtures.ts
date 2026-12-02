import { resolve } from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { config as loadEnv } from "dotenv";

import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

loadEnv({ path: resolve(__dirname, "../../../../.env"), quiet: true });

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing Authentication E2E environment: ${name}`);
  }
  return value;
}

const databaseUrl = requiredEnvironment("DATABASE_URL");
const normalUsername = requiredEnvironment("AUTH_E2E_NORMAL_USERNAME");
const forcedUsername = requiredEnvironment("AUTH_E2E_FORCED_USERNAME");
const adminAdminUsername = requiredEnvironment("ADMIN_E2E_ADMIN_USERNAME");
const adminCreatedUsername = requiredEnvironment("ADMIN_E2E_CREATED_USERNAME");
const adminTableA = requiredEnvironment("ADMIN_E2E_TABLE_A_NAME");
const adminTableB = requiredEnvironment("ADMIN_E2E_TABLE_B_NAME");
const tables_fieldsAdminUsername = requiredEnvironment("TABLES_FIELDS_E2E_ADMIN_USERNAME");
const tables_fieldsUsername = requiredEnvironment("TABLES_FIELDS_E2E_USERNAME");
const tables_fieldsTable = requiredEnvironment("TABLES_FIELDS_E2E_TABLE_NAME");
const recordsAdminUsername = process.env.RECORDS_E2E_ADMIN_USERNAME;
const recordsEditUsername = process.env.RECORDS_E2E_EDIT_USERNAME;
const recordsViewUsername = process.env.RECORDS_E2E_VIEW_USERNAME;
const recordsManageUsername = process.env.RECORDS_E2E_MANAGE_USERNAME;
const recordsTable = process.env.RECORDS_E2E_TABLE_NAME;
const gridAdminUsername = process.env.GRID_E2E_ADMIN_USERNAME;
const gridViewUsername = process.env.GRID_E2E_VIEW_USERNAME;
const gridEditUsername = process.env.GRID_E2E_EDIT_USERNAME;
const gridManageUsername = process.env.GRID_E2E_MANAGE_USERNAME;
const gridTable = process.env.GRID_E2E_TABLE_NAME;
const gridNoneTable = process.env.GRID_E2E_NONE_TABLE_NAME;
const relationsAdminUsername = process.env.RELATIONS_E2E_ADMIN_USERNAME;
const relationsEditUsername = process.env.RELATIONS_E2E_EDIT_USERNAME;
const relationsSourceTable = process.env.RELATIONS_E2E_SOURCE_TABLE_NAME;
const relationsTargetTable = process.env.RELATIONS_E2E_TARGET_TABLE_NAME;
const viewsAdminUsername = process.env.VIEWS_E2E_ADMIN_USERNAME;
const viewsViewUsername = process.env.VIEWS_E2E_VIEW_USERNAME;
const viewsTable = process.env.VIEWS_E2E_TABLE_NAME;
const viewsTargetTable = viewsTable ? `${viewsTable} Target` : undefined;
const formulasUsername = process.env.FORMULAS_E2E_USER_USERNAME;
const formulasTable = process.env.FORMULAS_E2E_TABLE_NAME;
const computedAdminUsername = process.env.COMPUTED_E2E_ADMIN_USERNAME;
const computedUserUsername = process.env.COMPUTED_E2E_USER_USERNAME;
const computedSourceTable = process.env.COMPUTED_E2E_SOURCE_TABLE_NAME;
const computedTargetTable = process.env.COMPUTED_E2E_TARGET_TABLE_NAME;

function recordsUsernames(): string[] {
  return [
    recordsAdminUsername,
    recordsEditUsername,
    recordsViewUsername,
    recordsManageUsername,
  ].filter((value): value is string => Boolean(value));
}

function gridUsernames(): string[] {
  return [
    gridAdminUsername,
    gridViewUsername,
    gridEditUsername,
    gridManageUsername,
  ].filter((value): value is string => Boolean(value));
}

function relationsUsernames(): string[] {
  return [relationsAdminUsername, relationsEditUsername].filter(
    (value): value is string => Boolean(value),
  );
}

function viewsUsernames(): string[] {
  return [viewsAdminUsername, viewsViewUsername].filter(
    (value): value is string => Boolean(value),
  );
}

function formulasUsernames(): string[] {
  return [formulasUsername].filter((value): value is string => Boolean(value));
}

function computedUsernames(): string[] {
  return [computedAdminUsername, computedUserUsername].filter((value): value is string => Boolean(value));
}

async function cleanup(prisma: PrismaClient): Promise<void> {
  const fixtureUsers = await prisma.user.findMany({
    where: {
      username: {
        in: [
          normalUsername,
          forcedUsername,
          adminAdminUsername,
          adminCreatedUsername,
          tables_fieldsAdminUsername,
          tables_fieldsUsername,
          ...recordsUsernames(),
          ...gridUsernames(),
          ...relationsUsernames(),
          ...viewsUsernames(),
          ...formulasUsernames(),
          ...computedUsernames(),
        ],
      },
    },
    select: { id: true },
  });
  const fixtureUserIds = fixtureUsers.map((user) => user.id);
  if (fixtureUserIds.length > 0) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: fixtureUserIds } } });
  }
  await prisma.dataTable.deleteMany({
    where: {
      name: {
        in: [
          adminTableA,
          adminTableB,
          tables_fieldsTable,
          recordsTable,
          gridTable,
          gridNoneTable,
          relationsSourceTable,
          relationsTargetTable,
          viewsTable,
          viewsTargetTable,
          formulasTable,
          computedSourceTable,
          computedTargetTable,
        ].filter(
          (value): value is string => Boolean(value),
        ),
      },
    },
  });
  await prisma.user.deleteMany({
    where: {
      username: {
        in: [
          normalUsername,
          forcedUsername,
          adminAdminUsername,
          adminCreatedUsername,
          tables_fieldsAdminUsername,
          tables_fieldsUsername,
          ...recordsUsernames(),
          ...gridUsernames(),
          ...relationsUsernames(),
          ...viewsUsernames(),
          ...formulasUsernames(),
        ],
      },
    },
  });
}

async function setup(prisma: PrismaClient): Promise<void> {
  const normalPassword = requiredEnvironment("AUTH_E2E_NORMAL_PASSWORD");
  const forcedPassword = requiredEnvironment("AUTH_E2E_FORCED_PASSWORD");
  const adminAdminPassword = requiredEnvironment("ADMIN_E2E_ADMIN_PASSWORD");
  const tables_fieldsAdminPassword = requiredEnvironment("TABLES_FIELDS_E2E_ADMIN_PASSWORD");
  await cleanup(prisma);
  const adminAdmin = await prisma.user.create({
    data: {
      username: adminAdminUsername,
      displayName: "User administration E2E 管理员",
      passwordHash: await hashPassword(adminAdminPassword),
      isAdmin: true,
      status: "active",
      mustChangePassword: false,
    },
  });
  await prisma.user.create({
    data: {
      username: tables_fieldsAdminUsername,
      displayName: "Tables and fields E2E 管理员",
      passwordHash: await hashPassword(tables_fieldsAdminPassword),
      isAdmin: true,
      status: "active",
      mustChangePassword: false,
    },
  });
  await prisma.user.createMany({
    data: [
      {
        username: normalUsername,
        displayName: "Authentication E2E 普通用户",
        passwordHash: await hashPassword(normalPassword),
        status: "active",
        mustChangePassword: false,
      },
      {
        username: forcedUsername,
        displayName: "Authentication E2E 普通登录用户",
        passwordHash: await hashPassword(forcedPassword),
        status: "active",
        mustChangePassword: false,
      },
    ],
  });
  if (
    recordsAdminUsername &&
    recordsEditUsername &&
    recordsViewUsername &&
    recordsManageUsername
  ) {
    const recordsAdminPassword = requiredEnvironment("RECORDS_E2E_ADMIN_PASSWORD");
    const recordsUserPassword = requiredEnvironment("RECORDS_E2E_USER_PASSWORD");
    const recordsAdminPasswordHash = await hashPassword(recordsAdminPassword);
    const recordsUserPasswordHash = await hashPassword(recordsUserPassword);
    await prisma.user.createMany({
      data: [
        {
          username: recordsAdminUsername,
          displayName: "Records E2E 管理员",
          passwordHash: recordsAdminPasswordHash,
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        ...[
          [recordsEditUsername, "Records E2E 编辑用户"],
          [recordsViewUsername, "Records E2E 查看用户"],
          [recordsManageUsername, "Records E2E 管理用户"],
        ].map(([username, displayName]) => ({
          username: username!,
          displayName: displayName!,
          passwordHash: recordsUserPasswordHash,
          status: "active",
          mustChangePassword: false,
        })),
      ],
    });
  }
  if (relationsAdminUsername && relationsEditUsername) {
    const relationsAdminPassword = requiredEnvironment("RELATIONS_E2E_ADMIN_PASSWORD");
    const relationsUserPasswordValue = requiredEnvironment("RELATIONS_E2E_USER_PASSWORD");
    await prisma.user.createMany({
      data: [
        {
          username: relationsAdminUsername,
          displayName: "Relations E2E 管理员",
          passwordHash: await hashPassword(relationsAdminPassword),
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        {
          username: relationsEditUsername,
          displayName: "Relations E2E 编辑用户",
          passwordHash: await hashPassword(relationsUserPasswordValue),
          status: "active",
          mustChangePassword: false,
        },
      ],
    });
  }
  if (viewsAdminUsername && viewsViewUsername && viewsTable) {
    const viewsAdminPassword = requiredEnvironment("VIEWS_E2E_ADMIN_PASSWORD");
    const viewsUserPassword = requiredEnvironment("VIEWS_E2E_USER_PASSWORD");
    await prisma.user.createMany({
      data: [
        {
          username: viewsAdminUsername,
          displayName: "Views E2E 管理员",
          passwordHash: await hashPassword(viewsAdminPassword),
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        {
          username: viewsViewUsername,
          displayName: "Views E2E 查看用户",
          passwordHash: await hashPassword(viewsUserPassword),
          status: "active",
          mustChangePassword: false,
        },
      ],
    });
  }
  if (
    gridAdminUsername &&
    gridViewUsername &&
    gridEditUsername &&
    gridManageUsername
  ) {
    const gridAdminPassword = requiredEnvironment("GRID_E2E_ADMIN_PASSWORD");
    const gridUserPassword = requiredEnvironment("GRID_E2E_USER_PASSWORD");
    const gridAdminPasswordHash = await hashPassword(gridAdminPassword);
    const gridUserPasswordHash = await hashPassword(gridUserPassword);
    await prisma.user.createMany({
      data: [
        {
          username: gridAdminUsername,
          displayName: "Data grid E2E 管理员",
          passwordHash: gridAdminPasswordHash,
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        ...[
          [gridViewUsername, "Data grid E2E 查看用户"],
          [gridEditUsername, "Data grid E2E 编辑用户"],
          [gridManageUsername, "Data grid E2E 管理用户"],
        ].map(([username, displayName]) => ({
          username: username!,
          displayName: displayName!,
          passwordHash: gridUserPasswordHash,
          status: "active" as const,
          mustChangePassword: false,
        })),
      ],
    });
  }
  if (computedAdminUsername && computedUserUsername) {
    const computedAdminPassword = requiredEnvironment("COMPUTED_E2E_ADMIN_PASSWORD");
    const computedUserPassword = requiredEnvironment("COMPUTED_E2E_USER_PASSWORD");
    await prisma.user.createMany({
      data: [
        {
          username: computedAdminUsername,
          displayName: "Computed fields E2E 管理员",
          passwordHash: await hashPassword(computedAdminPassword),
          isAdmin: true,
          status: "active",
          mustChangePassword: false,
        },
        {
          username: computedUserUsername,
          displayName: "Computed fields E2E 查看用户",
          passwordHash: await hashPassword(computedUserPassword),
          status: "active",
          mustChangePassword: false,
        },
      ],
    });
  }
  for (const [position, name] of [adminTableA, adminTableB].entries()) {
    await prisma.$transaction(async (transaction) => {
      const table = await transaction.dataTable.create({
        data: { name, position, createdById: adminAdmin.id },
      });
      const primaryField = await transaction.dataField.create({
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
        data: { primaryFieldId: primaryField.id },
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
          createdById: adminAdmin.id,
        },
      });
    });
  }
  console.log("Authentication through Computed fields E2E fixtures created.");
}

async function main(): Promise<void> {
  const operation = process.argv[2];
  if (operation !== "setup" && operation !== "cleanup") {
    throw new Error("Expected setup or cleanup operation");
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
  try {
    if (operation === "setup") {
      await setup(prisma);
    } else {
      await cleanup(prisma);
      console.log("Authentication through Computed fields E2E fixtures removed.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(
    "Authentication E2E fixture operation failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 1;
});
