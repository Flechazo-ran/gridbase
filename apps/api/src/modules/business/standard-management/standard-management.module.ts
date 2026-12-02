import { Module } from "@nestjs/common";

import { AuthModule } from "../../auth/auth.module";
import { AttachmentsModule } from "../../attachments/attachments.module";
import { PermissionsModule } from "../../permissions/permissions.module";
import { ParticipantImportController } from "./participant-import.controller";
import { ParticipantImportService } from "./participant-import.service";
import { ParticipantSourceExtractionService } from "./participant-source-extraction.service";
import { StandardManagementService } from "./standard-management.service";

@Module({
  imports: [AuthModule, AttachmentsModule, PermissionsModule],
  controllers: [ParticipantImportController],
  providers: [ParticipantImportService, ParticipantSourceExtractionService, StandardManagementService],
  exports: [StandardManagementService],
})
export class StandardManagementModule {}
