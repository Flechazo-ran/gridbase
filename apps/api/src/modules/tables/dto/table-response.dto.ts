import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { FieldType, TablePermission } from "@internal-multitable/shared";

export class PrimaryFieldSummaryDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  fieldType!: FieldType;
}

export class TableResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiProperty()
  position!: number;

  @ApiProperty({ format: "uuid" })
  primaryFieldId!: string;

  @ApiProperty({ type: PrimaryFieldSummaryDto })
  primaryField!: PrimaryFieldSummaryDto;

  @ApiProperty()
  fieldCount!: number;

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt!: Date;

  @ApiProperty({ enum: ["view", "edit", "manage"] })
  effectivePermission!: TablePermission;
}

export class DeleteTableResponseDto {
  @ApiProperty()
  success!: true;
}
