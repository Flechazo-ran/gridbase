import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { AttachmentFileValidator } from "./attachment-file-validator";
import { AttachmentMaterializerService } from "./attachment-materializer.service";
import { AttachmentStorageService } from "./attachment-storage.service";
import { AttachmentsController } from "./attachments.controller";
import { AttachmentsRepository } from "./attachments.repository";
import { AttachmentsService } from "./attachments.service";
import { AttachmentMaintenanceService } from "./attachment-maintenance.service";

@Module({
  imports: [AuditModule, AuthModule, PermissionsModule],
  controllers: [AttachmentsController],
  providers: [
    AttachmentFileValidator,
    AttachmentMaterializerService,
    AttachmentStorageService,
    AttachmentsRepository,
    AttachmentsService,
    AttachmentMaintenanceService,
  ],
  exports: [AttachmentMaterializerService, AttachmentStorageService, AttachmentsService],
})
export class AttachmentsModule {}
