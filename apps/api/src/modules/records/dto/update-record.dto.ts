import { Type } from "class-transformer";
import { ApiProperty } from "@nestjs/swagger";
import { IsInt, IsObject, Max, Min } from "class-validator";

import { TransformRecordData } from "./record-data.transform";

export class UpdateRecordDto {
  @ApiProperty({ minimum: 1, description: "Expected optimistic-lock version" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version!: number;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Patch values keyed by active Field UUID",
  })
  @TransformRecordData()
  @IsObject()
  data!: Record<string, unknown>;
}
