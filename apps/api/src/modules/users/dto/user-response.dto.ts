import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { User } from "../../../generated/prisma/client";

export class UserResponseDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  username!: string;

  @ApiProperty()
  displayName!: string;

  @ApiProperty()
  isAdmin!: boolean;

  @ApiProperty({ enum: ["active", "disabled"] })
  status!: string;

  @ApiProperty()
  mustChangePassword!: boolean;

  @ApiPropertyOptional({ format: "date-time", nullable: true })
  lastLoginAt!: Date | null;

  @ApiProperty({ format: "date-time" })
  createdAt!: Date;

  @ApiProperty({ format: "date-time" })
  updatedAt!: Date;
}

export function toUserResponse(user: User): UserResponseDto {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: user.isAdmin,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function toSafeAuditUser(user: User): Record<string, string | boolean | null> {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: user.isAdmin,
    status: user.status,
    mustChangePassword: user.mustChangePassword,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
  };
}
