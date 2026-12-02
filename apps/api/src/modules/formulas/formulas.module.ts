import { Module } from "@nestjs/common";

import { AdminModule } from "../admin/admin.module";
import { AuthModule } from "../auth/auth.module";
import { FieldsModule } from "../fields/fields.module";
import { FormulasController } from "./formulas.controller";

@Module({
  imports: [AdminModule, AuthModule, FieldsModule],
  controllers: [FormulasController],
})
export class FormulasModule {}
