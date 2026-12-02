import { Module } from "@nestjs/common";

import { FieldValueValidator } from "./field-value.validator";

@Module({
  providers: [FieldValueValidator],
  exports: [FieldValueValidator],
})
export class RecordValidationModule {}
