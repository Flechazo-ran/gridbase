import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { PrismaClient, type Prisma } from "../../src/generated/prisma/client";
import { AttachmentsRepository } from "../../src/modules/attachments/attachments.repository";

jest.setTimeout(240_000);

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing Attachments performance environment: ${name}`);
  return value;
}

function cookie(response: Response): string {
  const values = response.headers["set-cookie"];
  if (!Array.isArray(values) || !values[0]) throw new Error("Missing session cookie");
  return values[0].split(";", 1)[0]!;
}

const databaseUrl = required("DATABASE_URL");
const adminUsername = "admin";
const adminPassword = "admin";
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

describe("Attachments attachment metadata page materialization smoke", () => {
  let app: INestApplication;
  let adminId: string;
  let adminCookie: string;
  let tableId: string;
  let primaryFieldId: string;
  let attachmentFieldId: string;
  let inserted = 0;

  const server = () => app.getHttpServer();

  beforeAll(async () => {
    await prisma.$connect();
    const admin = await prisma.user.findFirstOrThrow({ where: { username: adminUsername, deletedAt: null } });
    adminId = admin.id;
    await prisma.user.update({ where: { id: admin.id }, data: { mustChangePassword: false } });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    adminCookie = cookie(await request(server()).post("/api/auth/login")
      .send({ username: adminUsername, password: adminPassword }).expect(200));
    const table = await request(server()).post("/api/tables").set("Cookie", adminCookie)
      .send({ name: "Attachments Attachment Performance" }).expect(201);
    tableId = table.body.id as string;
    primaryFieldId = table.body.primaryFieldId as string;
    attachmentFieldId = (await request(server()).post(`/api/tables/${tableId}/fields`).set("Cookie", adminCookie)
      .send({ name: "附件", fieldType: "attachment" }).expect(201)).body.id as string;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  async function insertUntil(target: number): Promise<void> {
    while (inserted < target) {
      const count = Math.min(1_000, target - inserted);
      const records: Prisma.RecordCreateManyInput[] = [];
      const attachments: Prisma.AttachmentCreateManyInput[] = [];
      const links: Prisma.RecordAttachmentCreateManyInput[] = [];
      for (let index = 0; index < count; index += 1) {
        const ordinal = inserted + index;
        const recordId = randomUUID();
        const attachmentId = randomUUID();
        records.push({
          id: recordId,
          tableId,
          data: { [primaryFieldId]: `Record ${ordinal}` },
          createdById: adminId,
          updatedById: adminId,
        });
        attachments.push({
          id: attachmentId,
          originalName: `attachment-${ordinal}.txt`,
          storedName: attachmentId,
          storagePath: `${attachmentId.slice(0, 2)}/${attachmentId.slice(2, 4)}/${attachmentId}`,
          mimeType: "text/plain",
          fileSize: 16n,
          sha256: "a".repeat(64),
          uploadedById: adminId,
        });
        links.push({ recordId, fieldId: attachmentFieldId, attachmentId, position: 0 });
      }
      await prisma.record.createMany({ data: records });
      await prisma.attachment.createMany({ data: attachments });
      await prisma.recordAttachment.createMany({ data: links });
      inserted += count;
    }
  }

  it("loads attachment metadata only for each 200-record page at 1k, 5k, and 10k", async () => {
    const linkSpy = jest.spyOn(AttachmentsRepository.prototype, "listActiveLinks");
    for (const [index, target] of [1_000, 5_000, 10_000].entries()) {
      await insertUntil(target);
      const started = performance.now();
      const response = await request(server()).get(`/api/tables/${tableId}/records?limit=200&offset=0`)
        .set("Cookie", adminCookie).expect(200);
      const elapsed = performance.now() - started;
      expect(response.body).toMatchObject({ total: target, limit: 200, offset: 0 });
      expect(response.body.items).toHaveLength(200);
      expect(response.body.items[0].data[attachmentFieldId]).toHaveLength(1);
      expect(linkSpy).toHaveBeenCalledTimes(index + 1);
      expect(linkSpy.mock.calls.at(-1)?.[0]).toHaveLength(200);
      expect(linkSpy.mock.calls.at(-1)?.[1]).toEqual([attachmentFieldId]);
      console.info(`[attachments-attachment-perf] records=${target} returned=200 elapsed=${elapsed.toFixed(1)}ms metadataPage=200`);
    }
    linkSpy.mockRestore();
  });
});
