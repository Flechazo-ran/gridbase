import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class RecordResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ format: "uuid" })
  tableId!: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "Active-field values keyed by Field UUID",
  })
  data!: Record<string, unknown>;

  @ApiProperty({ minimum: 1 })
  version!: number;

  @ApiProperty({ format: "uuid", nullable: true })
  createdBy!: string | null;

  @ApiProperty({ format: "uuid", nullable: true })
  updatedBy!: string | null;

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  relationDisplay?: Record<string, { accessible: boolean; values: Array<{ recordId: string; label: string; isDeleted: boolean }> }>;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "Per-Formula runtime errors; failed Formula values are materialized as null",
  })
  formulaErrors?: Record<string, { code: string; message: string }>;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: { type: "boolean" },
    description: "Per-Lookup/Rollup Target access. False values are redacted, including aggregate counts.",
  })
  computedAccess?: Record<string, boolean>;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "Isolated per-Record Lookup/Rollup runtime errors; failed computed values are null.",
  })
  computedErrors?: Record<string, { kind: "lookup" | "rollup"; code: string; message: string }>;

  @ApiPropertyOptional({
    type: "array",
    description: "Fact-contract provenance for a derived business row",
    items: { type: "object", properties: { recordId: { type: "string", format: "uuid" }, version: { type: "number" } } },
  })
  sourceContracts?: Array<{ recordId: string; version: number }>;
}

export class RecordListResponseDto {
  @ApiProperty({ type: RecordResponseDto, isArray: true })
  items!: RecordResponseDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}

export class RecordSummaryResponseDto {
  @ApiProperty()
  total!: number;

  @ApiProperty({ type: "object", additionalProperties: { type: "number" } })
  numericSums!: Record<string, number>;

  @ApiProperty({ type: "object", additionalProperties: { type: "object", additionalProperties: { type: "number" } } })
  optionCounts!: Record<string, Record<string, number>>;
}

export class DeleteRecordResponseDto {
  @ApiProperty()
  success!: true;
}

export class BatchDeleteRecordsResponseDto extends DeleteRecordResponseDto {
  @ApiProperty()
  deletedCount!: number;
}

export class BatchWriteCreatedResponseDto {
  @ApiProperty()
  clientId!: string;

  @ApiProperty({ type: RecordResponseDto })
  record!: RecordResponseDto;
}

export class BatchWriteRecordsResponseDto {
  @ApiProperty({ type: RecordResponseDto, isArray: true })
  updated!: RecordResponseDto[];

  @ApiProperty({ type: BatchWriteCreatedResponseDto, isArray: true })
  created!: BatchWriteCreatedResponseDto[];
}
