import type { Request } from "express";
import { ApiProperty } from "@nestjs/swagger";

import type { User } from "../../generated/prisma/client";

export class AuthUserDto {
  @ApiProperty({ format: "uuid" })
  id!: string;

  @ApiProperty()
  username!: string;

  @ApiProperty()
  displayName!: string;

  @ApiProperty()
  isAdmin!: boolean;

  @ApiProperty()
  mustChangePassword!: boolean;
}

export interface AuthenticatedSession {
  id: string;
  tokenHash: string;
}

export interface AuthenticatedRequest extends Request {
  authSession?: AuthenticatedSession;
  rawBody?: Buffer;
  user?: AuthUserDto;
}

export interface SessionMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface SessionResult {
  expiresAt: Date;
  sessionToken: string;
  user: AuthUserDto;
}

export function toAuthUser(user: User): AuthUserDto {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    isAdmin: user.isAdmin,
    mustChangePassword: user.mustChangePassword,
  };
}
