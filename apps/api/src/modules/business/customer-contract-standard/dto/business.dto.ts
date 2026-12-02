import { Type } from "class-transformer";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from "class-validator";

export class ParticipantPreviewDto {
  @ApiProperty({ maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  standardName!: string;

  @ApiProperty({ maxLength: 50_000 })
  @IsString()
  @MinLength(1)
  @MaxLength(50_000)
  rawParticipantsText!: string;
}

export class ParticipantCommitDto extends ParticipantPreviewDto {
  @ApiProperty({ minLength: 64, maxLength: 64 })
  @IsString()
  @MinLength(64)
  @MaxLength(64)
  previewToken!: string;
}

export class RematchRecordDto {
  @ApiProperty({ format: "uuid" })
  @IsUUID()
  id!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version!: number;
}

export class ParticipantRematchDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  standardName?: string;

  @ApiPropertyOptional({ type: RematchRecordDto, isArray: true, maxItems: 1_000 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1_000)
  @ValidateNested({ each: true })
  @Type(() => RematchRecordDto)
  records?: RematchRecordDto[];
}
