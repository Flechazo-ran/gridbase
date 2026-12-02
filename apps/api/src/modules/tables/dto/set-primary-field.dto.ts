import { ApiProperty } from "@nestjs/swagger";
import { IsUUID } from "class-validator";

export class SetPrimaryFieldDto {
  @ApiProperty({ format: "uuid" })
  @IsUUID()
  fieldId!: string;
}
