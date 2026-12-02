import { Injectable } from "@nestjs/common";

import type { AuditAction } from "@internal-multitable/shared";
import type { Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type DatabaseClient = Prisma.TransactionClient | PrismaService;

export interface WriteAuditInput {
  action: AuditAction;
  actorUserId: string;
  afterData?: Prisma.InputJsonValue;
  beforeData?: Prisma.InputJsonValue;
  ipAddress?: string | null;
  metadata: Prisma.InputJsonObject;
  recordId?: string | null;
  tableId?: string | null;
}

@Injectable()
export class AuditRepository {
  constructor(private readonly prisma: PrismaService) {}

  async write(
    input: WriteAuditInput,
    client: DatabaseClient = this.prisma,
  ): Promise<void> {
    await client.auditLog.create({
      data: {
        action: input.action,
        userId: input.actorUserId,
        beforeData: input.beforeData,
        afterData: input.afterData,
        metadata: input.metadata,
        ipAddress: input.ipAddress,
        recordId: input.recordId,
        tableId: input.tableId,
      },
    });
  }
}
