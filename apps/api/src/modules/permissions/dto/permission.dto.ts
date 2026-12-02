import { ApiProperty } from "@nestjs/swagger";
import { IsArray, IsString, ValidateNested } from "class-validator";
import { Type } from "class-transformer";

import type { TablePermission } from "@internal-multitable/shared";

export class TablePermissionInputDto {
  @ApiProperty({ format: "uuid" })
  @IsString()
  tableId!: string;

  @ApiProperty({ enum: ["view", "edit", "manage"] })
  @IsString()
  permission!: string;
}

export class ReplacePermissionsDto {
  @ApiProperty({
    description:
      "Replace granted permissions. Omitted tables have no authorization row.",
    type: TablePermissionInputDto,
    isArray: true,
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TablePermissionInputDto)
  permissions!: TablePermissionInputDto[];
}

export class PermissionTargetUserDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  username!: string;

  @ApiProperty()
  displayName!: string;

  @ApiProperty()
  isAdmin!: boolean;
}

export class TablePermissionResponseDto {
  @ApiProperty({ format: "uuid" })
  tableId!: string;

  @ApiProperty()
  tableName!: string;

  @ApiProperty({ enum: ["view", "edit", "manage"], nullable: true })
  permission!: TablePermission | null;
}

export class PermissionMatrixResponseDto {
  @ApiProperty({ type: PermissionTargetUserDto })
  user!: PermissionTargetUserDto;

  @ApiProperty({
    description: "System administrators have implicit access and cannot be configured.",
  })
  implicitAdmin!: boolean;

  @ApiProperty({ type: TablePermissionResponseDto, isArray: true })
  permissions!: TablePermissionResponseDto[];
}
