import { Module } from "@nestjs/common";

import { AdminModule } from "../../admin/admin.module";
import { AuthModule } from "../../auth/auth.module";
import { FieldsModule } from "../../fields/fields.module";
import { PermissionsModule } from "../../permissions/permissions.module";
import { RecordsModule } from "../../records/records.module";
import { TablesModule } from "../../tables/tables.module";
import { ViewsModule } from "../../views/views.module";
import { CustomerContractStandardConfigService } from "./business-config.service";
import { CustomerContractStandardController } from "./customer-contract-standard.controller";
import { CustomerContractStandardService } from "./customer-contract-standard.service";

@Module({
  imports: [AdminModule, AuthModule, FieldsModule, PermissionsModule, RecordsModule, TablesModule, ViewsModule],
  controllers: [CustomerContractStandardController],
  providers: [CustomerContractStandardConfigService, CustomerContractStandardService],
  exports: [CustomerContractStandardConfigService, CustomerContractStandardService],
})
export class CustomerContractStandardModule {}
