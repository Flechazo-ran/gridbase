import { Module } from "@nestjs/common";

import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { PermissionsModule } from "../permissions/permissions.module";
import { RecordValidationModule } from "../record-validation/record-validation.module";
import { RecordsModule } from "../records/records.module";
import { RecordDisplayService } from "../relations/record-display.service";
import { ViewsModule } from "../views/views.module";
import { ExportService } from "./export.service";
import { ImportExportController } from "./import-export.controller";
import { ImportExportRepository } from "./import-export.repository";
import { ImportExportService } from "./import-export.service";
import { ImportFileParser } from "./import-file-parser";
import { ImportSessionService } from "./import-session.service";
import { ImportValueParser } from "./import-value-parser";
import { StandardManagementModule } from "../business/standard-management/standard-management.module";

@Module({
  imports: [
    AuditModule,
    AuthModule,
    PermissionsModule,
    RecordsModule,
    RecordValidationModule,
    ViewsModule,
    StandardManagementModule,
  ],
  controllers: [ImportExportController],
  providers: [
    ExportService,
    ImportExportRepository,
    ImportExportService,
    ImportFileParser,
    ImportSessionService,
    ImportValueParser,
    RecordDisplayService,
  ],
})
export class ImportExportModule {}
