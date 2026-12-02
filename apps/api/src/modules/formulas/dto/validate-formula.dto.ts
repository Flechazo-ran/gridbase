import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsObject, IsOptional, IsUUID } from "class-validator";

export class ValidateFormulaDto {
  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  fieldId?: string;

  @ApiProperty({ type: "object", additionalProperties: true })
  @IsObject()
  config!: Record<string, unknown>;
}
