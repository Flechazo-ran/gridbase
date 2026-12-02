import { Injectable } from "@nestjs/common";

import type {
  AuthSession,
  Prisma,
  User,
} from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";
import type { SessionMetadata } from "./auth.types";

export type SessionWithUser = Prisma.AuthSessionGetPayload<{
  include: { user: true };
}>;

interface CreateSessionInput extends SessionMetadata {
  expiresAt: Date;
  tokenHash: string;
  userId: string;
}

type DatabaseClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class AuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  findUserForLogin(normalizedUsername: string): Promise<User | null> {
    return this.prisma.user.findFirst({
      where: {
        username: { equals: normalizedUsername, mode: "insensitive" },
        deletedAt: null,
      },
    });
  }

  findUserById(userId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }

  async createSessionForLogin(input: CreateSessionInput): Promise<AuthSession> {
    return this.prisma.$transaction(async (transaction) => {
      await transaction.user.update({
        where: { id: input.userId },
        data: { lastLoginAt: new Date() },
      });
      return transaction.authSession.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          expiresAt: input.expiresAt,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
        },
      });
    });
  }

  findSessionByTokenHash(tokenHash: string): Promise<SessionWithUser | null> {
    return this.prisma.authSession.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
  }

  async touchSessionIfStale(sessionId: string, staleBefore: Date): Promise<void> {
    await this.prisma.authSession.updateMany({
      where: {
        id: sessionId,
        revokedAt: null,
        lastSeenAt: { lt: staleBefore },
      },
      data: { lastSeenAt: new Date() },
    });
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.prisma.authSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeUserSessions(
    userId: string,
    client: DatabaseClient = this.prisma,
  ): Promise<void> {
    await client.authSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async updatePasswordAndRevokeSessions(input: {
    userId: string;
    passwordHash: string;
    ipAddress: string | null;
  }): Promise<void> {
    await this.prisma.$transaction(async (transaction) => {
      const now = new Date();
      await transaction.user.update({
        where: { id: input.userId },
        data: {
          passwordHash: input.passwordHash,
          mustChangePassword: false,
        },
      });
      await transaction.authSession.updateMany({
        where: { userId: input.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await transaction.auditLog.create({
        data: {
          action: "UPDATE",
          userId: input.userId,
          ipAddress: input.ipAddress,
          beforeData: { passwordChanged: false },
          afterData: { passwordChanged: true },
          metadata: { entityType: "user", eventType: "PASSWORD_CHANGED", targetUserId: input.userId },
        },
      });
    });
  }
}
