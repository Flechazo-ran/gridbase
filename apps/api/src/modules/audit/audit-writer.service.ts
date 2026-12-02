import { Injectable } from "@nestjs/common";

import type { Prisma } from "../../generated/prisma/client";
import { AuditRepository, type WriteAuditInput } from "./audit.repository";

@Injectable()
export class AuditWriter {
  constructor(private readonly repository: AuditRepository) {}

  write(
    input: WriteAuditInput,
    transaction?: Prisma.TransactionClient,
  ): Promise<void> {
    return this.repository.write(input, transaction);
  }
}
