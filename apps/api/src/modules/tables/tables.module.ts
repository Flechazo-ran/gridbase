import { Module } from "@nestjs/common";

import { AdminModule } from "../admin/admin.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { TablesController } from "./tables.controller";
import { TablesRepository } from "./tables.repository";
import { TablesService } from "./tables.service";

@Module({
  imports: [AdminModule, AuditModule, AuthModule, PermissionsModule],
  controllers: [TablesController],
  providers: [TablesRepository, TablesService],
  exports: [TablesService],
})
export class TablesModule {}
