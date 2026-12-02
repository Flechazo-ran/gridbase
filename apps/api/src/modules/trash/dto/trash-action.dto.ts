import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, Matches } from "class-validator";

export class TrashRestoreDto {
  @ApiPropertyOptional({ description: "Attachment restore requires the current Record version" })
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d*$/)
  expectedRecordVersion?: string;
}

export class TrashPurgeDto {
  @ApiProperty({ example: "PERMANENT_DELETE", description: "Required irreversible-action confirmation" })
  @IsOptional()
  @IsString()
  confirmation?: string;
}
