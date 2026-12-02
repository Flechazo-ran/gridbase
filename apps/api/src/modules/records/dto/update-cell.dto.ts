import { Type } from "class-transformer";
import { ApiProperty } from "@nestjs/swagger";
import { Allow, IsInt, Max, Min } from "class-validator";

export class UpdateCellDto {
  @ApiProperty({ minimum: 1, description: "Expected optimistic-lock version" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version!: number;

  @ApiProperty({ nullable: true, description: "Dynamic value; null clears the cell" })
  @Allow()
  value!: unknown;
}
