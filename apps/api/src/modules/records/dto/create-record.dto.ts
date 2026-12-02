import { ApiProperty } from "@nestjs/swagger";
import { IsObject } from "class-validator";

import { TransformRecordData } from "./record-data.transform";

export class CreateRecordDto {
  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Dynamic values keyed by active Field UUID",
  })
  @TransformRecordData()
  @IsObject()
  data!: Record<string, unknown>;
}
