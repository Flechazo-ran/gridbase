import { Module } from "@nestjs/common";

import { AdminModule } from "../admin/admin.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsController } from "./permissions.controller";
import { PermissionsRepository } from "./permissions.repository";
import { PermissionService } from "./permissions.service";

@Module({
  imports: [AdminModule, AuditModule, AuthModule],
  controllers: [PermissionsController],
  providers: [PermissionsRepository, PermissionService],
  exports: [PermissionService],
})
export class PermissionsModule {}
