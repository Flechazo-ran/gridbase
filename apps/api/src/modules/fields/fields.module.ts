import { Module } from "@nestjs/common";

import { AdminModule } from "../admin/admin.module";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { RecordValidationModule } from "../record-validation/record-validation.module";
import { FormulaFieldConfigValidator } from "../formulas/formula-field-config.validator";
import { FormulaMetadataService } from "../formulas/formula-metadata.service";
import { FieldConfigValidator } from "./field-config.validator";
import { ComputedFieldConfigValidator } from "./computed-field-config.validator";
import { FieldDependencyService } from "./field-dependency.service";
import { FieldsController } from "./fields.controller";
import { FieldsRepository } from "./fields.repository";
import { FieldsService } from "./fields.service";

@Module({
  imports: [
    AdminModule,
    AuditModule,
    AuthModule,
    PermissionsModule,
    RecordValidationModule,
  ],
  controllers: [FieldsController],
  providers: [
    FieldsRepository,
    ComputedFieldConfigValidator,
    FormulaFieldConfigValidator,
    FormulaMetadataService,
    FieldConfigValidator,
    FieldDependencyService,
    FieldsService,
  ],
  exports: [FieldsRepository, FieldsService, FieldConfigValidator, FieldDependencyService, FormulaFieldConfigValidator, FormulaMetadataService, ComputedFieldConfigValidator],
})
export class FieldsModule {}
