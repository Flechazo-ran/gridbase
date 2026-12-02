import { Module } from "@nestjs/common";

import { AdminModule } from "../admin/admin.module";
import { AuditModule } from "../audit/audit.module";
import { AttachmentsModule } from "../attachments/attachments.module";
import { RecordValidationModule } from "../record-validation/record-validation.module";
import { AuthModule } from "../auth/auth.module";
import { TrashController } from "./trash.controller";
import { TrashRepository } from "./trash.repository";
import { TrashService } from "./trash.service";
import { FieldsModule } from "../fields/fields.module";
import { RecordsModule } from "../records/records.module";
import { ViewsModule } from "../views/views.module";

@Module({
  imports: [AdminModule, AuditModule, AttachmentsModule, RecordValidationModule, AuthModule, FieldsModule, RecordsModule, ViewsModule],
  controllers: [TrashController],
  providers: [TrashRepository, TrashService],
})
export class TrashModule {}
