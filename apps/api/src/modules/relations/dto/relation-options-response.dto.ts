import { ApiProperty } from "@nestjs/swagger";

export class RelationOptionResponseDto {
  @ApiProperty({ format: "uuid" })
  recordId!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  isDeleted!: boolean;
}

export class RelationOptionsResponseDto {
  @ApiProperty({ type: RelationOptionResponseDto, isArray: true })
  items!: RelationOptionResponseDto[];

  @ApiProperty({
    type: RelationOptionResponseDto,
    isArray: true,
    description: "Permission-checked current selections, including soft-deleted historical targets",
  })
  selectedItems!: RelationOptionResponseDto[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;
}
