import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { RecordValidationModule } from "../record-validation/record-validation.module";
import { RelationsModule } from "../relations/relations.module";
import { FormulaEvaluationService } from "../formulas/formula-evaluation.service";
import { ComputedFieldsRepository } from "../computed/computed-fields.repository";
import { ComputedFieldsService } from "../computed/computed-fields.service";
import { RecordsController } from "./records.controller";
import { RecordsRepository } from "./records.repository";
import { RecordsService } from "./records.service";
import { AttachmentsModule } from "../attachments/attachments.module";
import { StandardManagementModule } from "../business/standard-management/standard-management.module";

@Module({
  imports: [AuditModule, AuthModule, PermissionsModule, RecordValidationModule, RelationsModule, AttachmentsModule, StandardManagementModule],
  controllers: [RecordsController],
  providers: [ComputedFieldsRepository, ComputedFieldsService, FormulaEvaluationService, RecordsRepository, RecordsService],
  exports: [FormulaEvaluationService, RecordsRepository, RecordsService],
})
export class RecordsModule {}
