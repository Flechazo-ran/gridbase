import { Type } from "class-transformer";
import { ApiProperty } from "@nestjs/swagger";
import { IsInt, Max, Min } from "class-validator";

export class DeleteRecordQueryDto {
  @ApiProperty({ minimum: 1, description: "Expected optimistic-lock version" })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  version!: number;
}
