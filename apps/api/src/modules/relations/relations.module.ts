import { Module } from "@nestjs/common";

import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { RecordDisplayService } from "./record-display.service";
import { RelationsController } from "./relations.controller";
import { RelationsRepository } from "./relations.repository";
import { RelationsService } from "./relations.service";

@Module({
  imports: [AuthModule, PermissionsModule],
  controllers: [RelationsController],
  providers: [RelationsRepository, RelationsService, RecordDisplayService],
  exports: [RelationsService, RecordDisplayService],
})
export class RelationsModule {}
