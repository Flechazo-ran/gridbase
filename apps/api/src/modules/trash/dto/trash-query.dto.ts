import { ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from "class-validator";

import { TRASH_RESOURCE_TYPES, type TrashResourceType } from "@internal-multitable/shared";

export class TrashQueryDto {
  @ApiPropertyOptional({ enum: TRASH_RESOURCE_TYPES })
  @IsOptional()
  @IsIn(TRASH_RESOURCE_TYPES)
  resourceType?: TrashResourceType;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  tableId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => typeof value === "string" ? value.trim() : value)
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({ format: "date-time" })
  @IsOptional()
  @IsString()
  deletedFrom?: string;

  @ApiPropertyOptional({ format: "date-time" })
  @IsOptional()
  @IsString()
  deletedTo?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 50;
}
