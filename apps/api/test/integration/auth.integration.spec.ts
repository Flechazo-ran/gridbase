import { createHmac, randomBytes, randomUUID } from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import argon2 from "argon2";
import request, { type Response } from "supertest";

import { AppModule } from "../../src/app.module";
import { configureApp } from "../../src/app.setup";
import { getAuthConfig } from "../../src/config/auth.config";
import { PrismaClient } from "../../src/generated/prisma/client";
import { hashPassword } from "../../src/modules/auth/auth.crypto";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required Authentication integration environment: ${name}`);
  }
  return value;
}

const connectionString = requiredEnvironment("DATABASE_URL");
const initialUsername = "admin";
const initialPassword = "admin";
const sessionSecret = requiredEnvironment("SESSION_SECRET");
const cookieName = process.env.SESSION_COOKIE_NAME ?? "imt_session";

const prisma = new PrismaClient({ adapter: new PrismaPg(connectionString) });
const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
const disabledPassword = `Disabled-${randomUUID()}`;
const changePasswordOld = `Current-${randomUUID()}`;
const changePasswordNew = `Changed-${randomUUID()}`;
const sessionUserPassword = `Session-${randomUUID()}`;

function rawToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokenHash(token: string): string {
  return createHmac("sha256", sessionSecret).update(token).digest("hex");
}

function cookieHeader(token: string): string {
  return `${cookieName}=${token}`;
}

function getSetCookieHeader(headers: Record<string, unknown>): string {
  const value = headers["set-cookie"];
  if (!Array.isArray(value) || typeof value[0] !== "string") {
    throw new Error("Expected a Set-Cookie header");
  }
  return value[0];
}

function getCookiePair(setCookie: string): string {
  const pair = setCookie.split(";", 1)[0];
  if (!pair) {
    throw new Error("Expected a cookie pair");
  }
  return pair;
}

function getCookieToken(cookiePair: string): string {
  const separator = cookiePair.indexOf("=");
  if (separator < 1) {
    throw new Error("Expected a cookie token");
  }
  return cookiePair.slice(separator + 1);
}

describe("Authentication authentication integration", () => {
  let app: INestApplication;
  let initialUserId: string;
  let initialCookie: string;
  let initialRawToken: string;
  let disabledUserId: string;
  let sessionUserId: string;
  let passwordChangeUserId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    await prisma.$connect();

    const initialUser = await prisma.user.findFirstOrThrow({
      where: {
        username: { equals: initialUsername, mode: "insensitive" },
        deletedAt: null,
      },
    });
    initialUserId = initialUser.id;

    const disabledUser = await prisma.user.create({
      data: {
        username: `auth_disabled_${suffix}`,
        displayName: "Authentication disabled fixture",
        passwordHash: await hashPassword(disabledPassword),
        status: "disabled",
        mustChangePassword: false,
      },
    });
    disabledUserId = disabledUser.id;

    const sessionUser = await prisma.user.create({
      data: {
        username: `auth_session_${suffix}`,
        displayName: "Authentication session fixture",
        passwordHash: await hashPassword(sessionUserPassword),
        mustChangePassword: false,
      },
    });
    sessionUserId = sessionUser.id;

    const passwordUser = await prisma.user.create({
      data: {
        username: `auth_password_${suffix}`,
        displayName: "Authentication password fixture",
        passwordHash: await hashPassword(changePasswordOld),
        mustChangePassword: true,
      },
    });
    passwordChangeUserId = passwordUser.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: {
        OR: [
          { id: initialUserId },
          { username: { startsWith: "auth_" } },
        ],
      },
    });
    const remaining = await prisma.user.count({
      where: { username: { startsWith: "auth_" } },
    });
    expect(remaining).toBe(0);
    await prisma.$disconnect();
    await app.close();
  });

  it("creates one idempotent Argon2id initial administrator", async () => {
    const admins = await prisma.user.findMany({
      where: {
        username: { equals: initialUsername, mode: "insensitive" },
        deletedAt: null,
      },
    });
    expect(admins).toHaveLength(1);
    expect(admins[0]).toMatchObject({
      isAdmin: true,
      status: "active",
      mustChangePassword: false,
    });
    expect(admins[0]?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(admins[0]?.passwordHash).not.toBe(initialPassword);
    await expect(
      argon2.verify(admins[0]?.passwordHash ?? "", initialPassword),
    ).resolves.toBe(true);
  });

  it("logs in with a safe DTO and hardened cookie", async () => {
    const response = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: initialUsername.toUpperCase(), password: initialPassword })
      .expect(200);

    const setCookie = getSetCookieHeader(response.headers);
    initialCookie = getCookiePair(setCookie);
    initialRawToken = getCookieToken(initialCookie);
    const body = response.body as Record<string, unknown>;

    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toMatch(/Expires=/);
    expect(body).toMatchObject({
      id: initialUserId,
      username: initialUsername,
      isAdmin: true,
      mustChangePassword: false,
    });
    for (const forbidden of [
      "password_hash",
      "passwordHash",
      "token_hash",
      "tokenHash",
      "sessionToken",
      "SESSION_SECRET",
    ]) {
      expect(body).not.toHaveProperty(forbidden);
    }
    expect(JSON.stringify(body)).not.toContain(initialRawToken);
    expect(JSON.stringify(body)).not.toContain(sessionSecret);
  });

  it("stores only the HMAC token hash and the configured TTL", async () => {
    const session = await prisma.authSession.findFirstOrThrow({
      where: { userId: initialUserId, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });
    expect(session.tokenHash).not.toBe(initialRawToken);
    expect(session.tokenHash).toBe(tokenHash(initialRawToken));
    expect(session.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    const ttlHours =
      (session.expiresAt.getTime() - session.createdAt.getTime()) / 3_600_000;
    expect(ttlHours).toBeGreaterThan(11.9);
    expect(ttlHours).toBeLessThanOrEqual(12.1);
  });

  it("enforces Secure cookies in production configuration", () => {
    const previousNodeEnvironment = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(getAuthConfig().secureCookie).toBe(true);
    } finally {
      if (previousNodeEnvironment === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnvironment;
      }
    }
  });

  it("uses one INVALID_CREDENTIALS response for wrong and unknown users", async () => {
    const wrongPassword = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: initialUsername, password: "not-the-password" })
      .expect(401);
    const unknownUser = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: `auth_missing_${suffix}`, password: initialPassword })
      .expect(401);

    expect(wrongPassword.body).toEqual(unknownUser.body);
    expect(wrongPassword.body).toEqual({
      code: "INVALID_CREDENTIALS",
      message: "用户名或密码错误",
      details: {},
    });
  });

  it("reveals disabled status only after a correct password", async () => {
    const disabledUser = await prisma.user.findUniqueOrThrow({
      where: { id: disabledUserId },
    });
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: disabledUser.username, password: disabledPassword })
      .expect(403)
      .expect({ code: "ACCOUNT_DISABLED", message: "账号已被禁用", details: {} });
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: disabledUser.username, password: "wrong-password" })
      .expect(401)
      .expect({
        code: "INVALID_CREDENTIALS",
        message: "用户名或密码错误",
        details: {},
      });
  });

  it("rejects /me without a cookie and accepts a valid cookie", async () => {
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .expect(401)
      .expect({
        code: "UNAUTHORIZED",
        message: "未登录或登录已失效",
        details: {},
      });
    const response = await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", initialCookie)
      .expect(200);
    const body = response.body as Record<string, unknown>;
    expect(body).toMatchObject({ id: initialUserId, mustChangePassword: false });
    expect(body).not.toHaveProperty("passwordHash");
    expect(body).not.toHaveProperty("tokenHash");
  });

  it("rejects expired and revoked sessions", async () => {
    const expiredToken = rawToken();
    await prisma.authSession.create({
      data: {
        userId: sessionUserId,
        tokenHash: tokenHash(expiredToken),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", cookieHeader(expiredToken))
      .expect(401);

    const revokedToken = rawToken();
    await prisma.authSession.create({
      data: {
        userId: sessionUserId,
        tokenHash: tokenHash(revokedToken),
        expiresAt: new Date(Date.now() + 3_600_000),
        revokedAt: new Date(),
      },
    });
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", cookieHeader(revokedToken))
      .expect(401);
  });

  it("invalidates existing sessions when a user is disabled or deleted", async () => {
    const disabledToken = rawToken();
    await prisma.authSession.create({
      data: {
        userId: sessionUserId,
        tokenHash: tokenHash(disabledToken),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    await prisma.user.update({
      where: { id: sessionUserId },
      data: { status: "disabled" },
    });
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", cookieHeader(disabledToken))
      .expect(401);

    await prisma.user.update({
      where: { id: sessionUserId },
      data: { status: "active", deletedAt: new Date() },
    });
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", cookieHeader(disabledToken))
      .expect(401);
    const deletedUser = await prisma.user.findUniqueOrThrow({
      where: { id: sessionUserId },
    });
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: deletedUser.username, password: sessionUserPassword })
      .expect(401)
      .expect({
        code: "INVALID_CREDENTIALS",
        message: "用户名或密码错误",
        details: {},
      });
  });

  it("logs out idempotently, revokes the session, and clears the cookie", async () => {
    const logoutToken = rawToken();
    await prisma.authSession.create({
      data: {
        userId: passwordChangeUserId,
        tokenHash: tokenHash(logoutToken),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const response = await request(app.getHttpServer())
      .post("/api/auth/logout")
      .set("Cookie", cookieHeader(logoutToken))
      .expect(204);
    expect(getSetCookieHeader(response.headers)).toMatch(
      new RegExp(`^${cookieName}=;.*HttpOnly.*SameSite=Lax`),
    );
    expect(
      (
        await prisma.authSession.findUniqueOrThrow({
          where: { tokenHash: tokenHash(logoutToken) },
        })
      ).revokedAt,
    ).not.toBeNull();
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", cookieHeader(logoutToken))
      .expect(401);
    await request(app.getHttpServer()).post("/api/auth/logout").expect(204);
  });

  it("changes passwords with policy checks, revokes every session, and requires login again", async () => {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: passwordChangeUserId },
    });
    const loginResponse = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: user.username, password: changePasswordOld })
      .expect(200);
    const oldCookie = getCookiePair(getSetCookieHeader(loginResponse.headers));
    const oldHash = user.passwordHash;

    await request(app.getHttpServer())
      .post("/api/auth/change-password")
      .set("Cookie", oldCookie)
      .send({ currentPassword: "wrong-current", newPassword: changePasswordNew })
      .expect(400)
      .expect({
        code: "INVALID_CURRENT_PASSWORD",
        message: "当前密码不正确",
        details: {},
      });
    await request(app.getHttpServer())
      .post("/api/auth/change-password")
      .set("Cookie", oldCookie)
      .send({ currentPassword: changePasswordOld, newPassword: "short" })
      .expect(400)
      .expect((response: Response) => {
        expect(response.body.code).toBe("PASSWORD_POLICY_VIOLATION");
      });
    await request(app.getHttpServer())
      .post("/api/auth/change-password")
      .set("Cookie", oldCookie)
      .send({ currentPassword: changePasswordOld, newPassword: changePasswordOld })
      .expect(400)
      .expect((response: Response) => {
        expect(response.body.code).toBe("PASSWORD_POLICY_VIOLATION");
      });

    const changedResponse = await request(app.getHttpServer())
      .post("/api/auth/change-password")
      .set("Cookie", oldCookie)
      .send({ currentPassword: changePasswordOld, newPassword: changePasswordNew })
      .expect(200);
    expect(getSetCookieHeader(changedResponse.headers)).toMatch(new RegExp(`^${cookieName}=;`));
    expect(changedResponse.body).toMatchObject({ mustChangePassword: false });

    const changedUser = await prisma.user.findUniqueOrThrow({
      where: { id: passwordChangeUserId },
    });
    expect(changedUser.mustChangePassword).toBe(false);
    expect(changedUser.passwordHash).not.toBe(oldHash);
    await expect(argon2.verify(changedUser.passwordHash, changePasswordOld)).resolves.toBe(
      false,
    );
    await expect(argon2.verify(changedUser.passwordHash, changePasswordNew)).resolves.toBe(
      true,
    );

    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", oldCookie)
      .expect(401);
    await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: user.username, password: changePasswordOld })
      .expect(401);
    const relogin = await request(app.getHttpServer())
      .post("/api/auth/login")
      .send({ username: user.username, password: changePasswordNew })
      .expect(200);
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", getCookiePair(getSetCookieHeader(relogin.headers)))
      .expect(200)
      .expect((response: Response) => expect(response.body.mustChangePassword).toBe(false));

    const activeSessions = await prisma.authSession.count({
      where: { userId: passwordChangeUserId, revokedAt: null },
    });
    expect(activeSessions).toBe(1);
  });

  it("returns the unified 429 response after the login limit", async () => {
    let throttled = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const response = await request(app.getHttpServer())
        .post("/api/auth/login")
        .send({ username: `auth_rate_${suffix}`, password: "invalid" });
      if (response.status === 429) {
        expect(response.body).toEqual({
          code: "TOO_MANY_LOGIN_ATTEMPTS",
          message: "登录尝试过于频繁，请稍后再试",
          details: {},
        });
        throttled = true;
        break;
      }
    }
    expect(throttled).toBe(true);
  });
});
