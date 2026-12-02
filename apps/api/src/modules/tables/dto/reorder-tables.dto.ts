import { ApiProperty } from "@nestjs/swagger";
import { IsArray, IsUUID } from "class-validator";

export class ReorderTablesDto {
  @ApiProperty({ type: String, isArray: true, format: "uuid" })
  @IsArray()
  @IsUUID("4", { each: true })
  tableIds!: string[];
}
