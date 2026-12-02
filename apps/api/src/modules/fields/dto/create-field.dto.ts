import { Transform } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

import { BASIC_EDITABLE_FIELD_TYPES } from "@internal-multitable/shared";

export class CreateFieldDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: BASIC_EDITABLE_FIELD_TYPES })
  @IsString()
  fieldType!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  readonly?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  uniqueValue?: boolean;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "Strict type-specific config. Lookup uses relationFieldId/targetFieldId; Rollup also uses a frozen aggregation.",
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}
