import { HttpStatus, Injectable } from "@nestjs/common";

import { ApiException } from "../../common/api.exception";
import { getAuthConfig } from "../../config/auth.config";
import {
  createSessionToken,
  hashPassword,
  hashSessionToken,
  validatePasswordLength,
  verifyPassword,
} from "./auth.crypto";
import { AuthRepository } from "./auth.repository";
import type {
  AuthenticatedSession,
  AuthUserDto,
  SessionMetadata,
  SessionResult,
} from "./auth.types";
import { toAuthUser } from "./auth.types";

const LAST_SEEN_WRITE_INTERVAL_MS = 5 * 60 * 1_000;

export interface AuthenticatedIdentity {
  session: AuthenticatedSession;
  user: AuthUserDto;
}

@Injectable()
export class AuthService {
  private readonly config = getAuthConfig();
  private readonly dummyHash = hashPassword(createSessionToken());

  constructor(private readonly repository: AuthRepository) {}

  async login(
    username: string,
    password: string,
    metadata: SessionMetadata,
  ): Promise<SessionResult> {
    const normalizedUsername = username.trim();
    const user = normalizedUsername
      ? await this.repository.findUserForLogin(normalizedUsername)
      : null;
    const passwordHash = user?.passwordHash ?? (await this.dummyHash);
    const passwordValid = await verifyPassword(passwordHash, password);

    if (!user || !passwordValid) {
      throw new ApiException(
        HttpStatus.UNAUTHORIZED,
        "INVALID_CREDENTIALS",
        "用户名或密码错误",
      );
    }
    if (user.status !== "active") {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        "ACCOUNT_DISABLED",
        "账号已被禁用",
      );
    }

    const session = this.createSessionMaterial();
    await this.repository.createSessionForLogin({
      userId: user.id,
      tokenHash: session.tokenHash,
      expiresAt: session.expiresAt,
      ...metadata,
    });

    return {
      user: toAuthUser(user),
      sessionToken: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  async authenticate(rawToken: string | undefined): Promise<AuthenticatedIdentity> {
    if (!rawToken) {
      throw this.unauthorized();
    }

    const tokenHash = hashSessionToken(rawToken, this.config.sessionSecret);
    const session = await this.repository.findSessionByTokenHash(tokenHash);
    const now = new Date();

    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      session.user.deletedAt !== null ||
      session.user.status !== "active"
    ) {
      throw this.unauthorized();
    }

    const staleBefore = new Date(now.getTime() - LAST_SEEN_WRITE_INTERVAL_MS);
    await this.repository.touchSessionIfStale(session.id, staleBefore);

    return {
      user: toAuthUser(session.user),
      session: { id: session.id, tokenHash },
    };
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) {
      return;
    }
    await this.repository.revokeSession(
      hashSessionToken(rawToken, this.config.sessionSecret),
    );
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    metadata: SessionMetadata,
  ): Promise<SessionResult> {
    const user = await this.repository.findUserById(userId);
    if (!user || user.deletedAt !== null || user.status !== "active") {
      throw this.unauthorized();
    }

    if (!(await verifyPassword(user.passwordHash, currentPassword))) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "INVALID_CURRENT_PASSWORD",
        "当前密码不正确",
      );
    }

    const policyError = validatePasswordLength(
      newPassword,
      this.config.passwordMinLength,
    );
    if (policyError) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "PASSWORD_POLICY_VIOLATION",
        policyError,
      );
    }
    if (
      newPassword === currentPassword ||
      (await verifyPassword(user.passwordHash, newPassword))
    ) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        "PASSWORD_POLICY_VIOLATION",
        "新密码不能与当前密码相同",
      );
    }

    const passwordHash = await hashPassword(newPassword);
    await this.repository.updatePasswordAndRevokeSessions({
      userId: user.id,
      passwordHash,
      ipAddress: metadata.ipAddress,
    });

    return {
      user: toAuthUser({
        ...user,
        passwordHash,
        mustChangePassword: false,
      }),
      sessionToken: "",
      expiresAt: new Date(0),
    };
  }

  private createSessionMaterial(): {
    expiresAt: Date;
    rawToken: string;
    tokenHash: string;
  } {
    const rawToken = createSessionToken();
    return {
      rawToken,
      tokenHash: hashSessionToken(rawToken, this.config.sessionSecret),
      expiresAt: new Date(
        Date.now() + this.config.sessionTtlHours * 60 * 60 * 1_000,
      ),
    };
  }

  private unauthorized(): ApiException {
    return new ApiException(
      HttpStatus.UNAUTHORIZED,
      "UNAUTHORIZED",
      "未登录或登录已失效",
    );
  }
}
