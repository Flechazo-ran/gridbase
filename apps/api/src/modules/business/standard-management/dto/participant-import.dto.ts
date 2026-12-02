import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export const PARTICIPANT_IMPORT_SOURCE_TYPES = ["paste", "word", "excel", "image"] as const;
export type ParticipantImportSourceType = (typeof PARTICIPANT_IMPORT_SOURCE_TYPES)[number];

export class ParticipantImportPreviewDto {
  @ApiProperty({ format: "uuid" })
  @IsUUID()
  standardId!: string;

  @ApiProperty({ maxLength: 50_000 })
  @IsString()
  @MinLength(1)
  @MaxLength(50_000)
  rawText!: string;

  @ApiPropertyOptional({ enum: PARTICIPANT_IMPORT_SOURCE_TYPES, default: "paste" })
  @IsOptional()
  @IsIn(PARTICIPANT_IMPORT_SOURCE_TYPES)
  sourceType?: ParticipantImportSourceType;
}

export class ParticipantImportCommitDto extends ParticipantImportPreviewDto {
  @ApiProperty({ description: "预览时的当前名单版本；尚未导入时为 0", minimum: 0 })
  @IsInt()
  @Min(0)
  expectedCurrentVersion!: number;
}
