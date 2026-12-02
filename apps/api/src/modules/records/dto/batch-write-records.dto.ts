import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { TransformRecordData } from "./record-data.transform";

export class BatchWriteUpdateDto {
  @ApiProperty({ format: "uuid" })
  @IsUUID()
  id!: string;

  @ApiProperty({ minimum: 1, description: "Expected optimistic-lock version" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version!: number;

  @ApiProperty({ type: "object", additionalProperties: true })
  @TransformRecordData()
  @IsObject()
  data!: Record<string, unknown>;
}

export class BatchWriteCreateDto {
  @ApiProperty({ description: "Client correlation ID returned unchanged" })
  @IsString()
  @MaxLength(100)
  clientId!: string;

  @ApiProperty({ type: "object", additionalProperties: true })
  @TransformRecordData()
  @IsObject()
  data!: Record<string, unknown>;
}

export class BatchWriteRecordsDto {
  @ApiPropertyOptional({ type: BatchWriteUpdateDto, isArray: true, maxItems: 500 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => BatchWriteUpdateDto)
  updates?: BatchWriteUpdateDto[];

  @ApiPropertyOptional({ type: BatchWriteCreateDto, isArray: true, maxItems: 500 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => BatchWriteCreateDto)
  creates?: BatchWriteCreateDto[];
}
