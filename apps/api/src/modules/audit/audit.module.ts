import { Module } from "@nestjs/common";

import { AuditRepository } from "./audit.repository";
import { AuditWriter } from "./audit-writer.service";
import { AuditAdminController } from "./audit-admin.controller";
import { AuditAdminService } from "./audit-admin.service";
import { AdminModule } from "../admin/admin.module";
import { AuthModule } from "../auth/auth.module";

@Module({
  imports: [AdminModule, AuthModule],
  controllers: [AuditAdminController],
  providers: [AuditRepository, AuditWriter, AuditAdminService],
  exports: [AuditWriter],
})
export class AuditModule {}
