import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { ALL_FIELD_TYPES, type ComputedFieldMeta, type FieldType } from "@internal-multitable/shared";

export class FieldOptionResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ format: "uuid" })
  fieldId!: string;

  @ApiProperty()
  label!: string;

  @ApiPropertyOptional({ nullable: true })
  color!: string | null;

  @ApiProperty()
  position!: number;

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty()
  isDeleted!: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  deletedAt!: Date | null;
}

export class FieldResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty({ format: "uuid" })
  tableId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ALL_FIELD_TYPES })
  fieldType!: FieldType;

  @ApiProperty()
  position!: number;

  @ApiProperty()
  required!: boolean;

  @ApiProperty()
  readonly!: boolean;

  @ApiProperty()
  uniqueValue!: boolean;

  @ApiProperty({ type: "object", additionalProperties: true })
  config!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "Derived Lookup/Rollup result metadata. Inaccessible Target metadata is reduced to kind/accessibility.",
  })
  computedMeta?: ComputedFieldMeta;

  @ApiProperty()
  isPrimary!: boolean;

  @ApiProperty({ type: FieldOptionResponseDto, isArray: true })
  options!: FieldOptionResponseDto[];

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt!: Date;
}

export class DeleteFieldResponseDto {
  @ApiProperty()
  success!: true;
}
