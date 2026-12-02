import { ApiProperty } from "@nestjs/swagger";
import { IsArray, IsUUID } from "class-validator";

export class ReorderFieldsDto {
  @ApiProperty({ type: String, isArray: true, format: "uuid" })
  @IsArray()
  @IsUUID("4", { each: true })
  fieldIds!: string[];
}
