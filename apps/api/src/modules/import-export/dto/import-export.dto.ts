import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  EXPORT_FORMATS,
  EXPORT_SCOPES,
  IMPORT_DELIMITERS,
  IMPORT_ENCODINGS,
  type ExportFormat,
  type ExportScope,
  type ImportDelimiter,
  type ImportEncoding,
} from "@internal-multitable/shared";

import { MAX_IMPORT_COLUMNS, MAX_IMPORT_HEADER_ROW } from "../import-export.constants";

export class PreviewImportDto {
  @ApiPropertyOptional({ enum: IMPORT_ENCODINGS, default: "auto" })
  @IsOptional()
  @IsIn(IMPORT_ENCODINGS)
  encoding?: ImportEncoding;

  @ApiPropertyOptional({ enum: IMPORT_DELIMITERS, default: "auto" })
  @IsOptional()
  @IsIn(IMPORT_DELIMITERS)
  delimiter?: ImportDelimiter;

  @ApiPropertyOptional({ description: "XLSX worksheet name to preview" })
  @IsOptional()
  @IsString()
  sheetName?: string;
}

export class ImportColumnMappingDto {
  @ApiProperty({ minimum: 0, maximum: MAX_IMPORT_COLUMNS - 1 })
  @IsInt()
  @Min(0)
  @Max(MAX_IMPORT_COLUMNS - 1)
  sourceColumnIndex!: number;

  @ApiProperty({ format: "uuid" })
  @IsUUID()
  targetFieldId!: string;
}

export class ValidateImportDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  sheetName?: string;

  @ApiProperty({ minimum: 1, maximum: MAX_IMPORT_HEADER_ROW })
  @IsInt()
  @Min(1)
  @Max(MAX_IMPORT_HEADER_ROW)
  headerRow!: number;

  @ApiPropertyOptional({ enum: IMPORT_ENCODINGS, default: "auto" })
  @IsOptional()
  @IsIn(IMPORT_ENCODINGS)
  encoding?: ImportEncoding;

  @ApiPropertyOptional({ enum: IMPORT_DELIMITERS, default: "auto" })
  @IsOptional()
  @IsIn(IMPORT_DELIMITERS)
  delimiter?: ImportDelimiter;

  @ApiProperty({ type: [ImportColumnMappingDto], maxItems: MAX_IMPORT_COLUMNS })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMPORT_COLUMNS)
  @ValidateNested({ each: true })
  @Type(() => ImportColumnMappingDto)
  mappings!: ImportColumnMappingDto[];
}

export class CommitImportDto extends ValidateImportDto {
  @ApiProperty({ description: "Hash returned by the latest successful validation" })
  @IsString()
  validationHash!: string;
}

export class ExportTableDto {
  @ApiProperty({ enum: EXPORT_FORMATS })
  @IsIn(EXPORT_FORMATS)
  format!: ExportFormat;

  @ApiProperty({ enum: EXPORT_SCOPES })
  @IsIn(EXPORT_SCOPES)
  scope!: ExportScope;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUUID()
  viewId?: string;

  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  @IsOptional()
  query?: Record<string, unknown>;

  @ApiPropertyOptional({ type: [String], format: "uuid" })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_IMPORT_COLUMNS)
  @IsUUID(undefined, { each: true })
  fieldIds?: string[];
}
