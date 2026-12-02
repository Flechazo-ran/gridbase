import { Transform } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsOptional } from "class-validator";

export class ListFieldsQueryDto {
  @ApiPropertyOptional({
    default: false,
    description: "Include soft-deleted select options for historical Record display",
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === "true")
  @IsBoolean()
  includeDeletedOptions = false;
}
