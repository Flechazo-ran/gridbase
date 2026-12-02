import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { RecordsModule } from "../records/records.module";
import { RelationsModule } from "../relations/relations.module";
import { RecordQueryService } from "./record-query.service";
import { ViewConfigValidator } from "./view-config.validator";
import { ViewsController } from "./views.controller";
import { ViewsRepository } from "./views.repository";
import { ViewsService } from "./views.service";
import { StandardManagementModule } from "../business/standard-management/standard-management.module";

@Module({
  imports: [AuditModule, AuthModule, PermissionsModule, RecordsModule, RelationsModule, StandardManagementModule],
  controllers: [ViewsController],
  providers: [ViewsRepository, ViewConfigValidator, RecordQueryService, ViewsService],
  exports: [RecordQueryService, ViewConfigValidator, ViewsRepository, ViewsService],
})
export class ViewsModule {}
