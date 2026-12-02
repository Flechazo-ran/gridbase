import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsUUID, Min } from "class-validator";

export class AttachmentVersionDto {
  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}

export class AttachmentReorderDto extends AttachmentVersionDto {
  @ApiProperty({ type: [String], format: "uuid" })
  @IsUUID("4", { each: true })
  attachmentIds!: string[];
}

export class AttachmentDtoSchema {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  position!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  available!: boolean;
}

export class AttachmentMutationResponseDto {
  @ApiProperty({ format: "uuid" })
  recordId!: string;

  @ApiProperty({ minimum: 1 })
  version!: number;

  @ApiProperty({ type: "object", additionalProperties: { type: "array", items: { $ref: "#/components/schemas/AttachmentDtoSchema" } } })
  attachments!: Record<string, AttachmentDtoSchema[]>;
}

export class AttachmentDownloadResponseDto {
  @ApiPropertyOptional({ description: "The endpoint streams the binary response." })
  description?: string;
}
