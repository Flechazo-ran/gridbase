import "./config/load-environment";

import { Module } from "@nestjs/common";

import { PrismaModule } from "./database/prisma.module";
import { AuthModule } from "./modules/auth/auth.module";
import { FieldsModule } from "./modules/fields/fields.module";
import { HealthModule } from "./modules/health/health.module";
import { PermissionsModule } from "./modules/permissions/permissions.module";
import { RecordsModule } from "./modules/records/records.module";
import { RelationsModule } from "./modules/relations/relations.module";
import { TablesModule } from "./modules/tables/tables.module";
import { UsersModule } from "./modules/users/users.module";
import { ViewsModule } from "./modules/views/views.module";
import { FormulasModule } from "./modules/formulas/formulas.module";
import { ImportExportModule } from "./modules/import-export/import-export.module";
import { AttachmentsModule } from "./modules/attachments/attachments.module";
import { TrashModule } from "./modules/trash/trash.module";
import { BusinessBootstrapModule } from "./bootstrap/business-bootstrap.module";

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    HealthModule,
    UsersModule,
    PermissionsModule,
    TablesModule,
    FieldsModule,
    RelationsModule,
    RecordsModule,
    ViewsModule,
    FormulasModule,
    ImportExportModule,
    AttachmentsModule,
    TrashModule,
    BusinessBootstrapModule,
  ],
})
export class AppModule {}
