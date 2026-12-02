import { Transform } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";

import { BASIC_EDITABLE_FIELD_TYPES } from "@internal-multitable/shared";

export class UpdateFieldDto {
  @ApiPropertyOptional({ enum: BASIC_EDITABLE_FIELD_TYPES })
  @IsOptional()
  @IsString()
  fieldType?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  readonly?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  uniqueValue?: boolean;

  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}
