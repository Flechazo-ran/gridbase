import type { PrismaClient } from "../generated/prisma/client";
import {
  assertSafeLocalPasswordResetTarget,
  LOCAL_PASSWORD_RESET_BLOCKED,
  resetLocalPasswords,
} from "./local-password-reset";

describe("local password reset", () => {
  it.each([
    { nodeEnv: "production", databaseUrl: "postgresql://user:pass@localhost:5432/internal_multitable", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@database.example/internal_multitable", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@localhost/other_database", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@localhost/internal_multitable", dockerTargetVerified: false },
  ])("rejects an unsafe target %#", (target) => {
    expect(() => assertSafeLocalPasswordResetTarget(target)).toThrow(LOCAL_PASSWORD_RESET_BLOCKED);
  });

  it("accepts only the verified local Docker development database", () => {
    expect(assertSafeLocalPasswordResetTarget({
      nodeEnv: "development",
      databaseUrl: "postgresql://user:pass@127.0.0.1:5432/internal_multitable?schema=public",
      dockerTargetVerified: true,
    }).pathname).toBe("/internal_multitable");
  });

  it("updates only password authentication fields and revokes sessions atomically", async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: "admin-id", username: "admin" },
      { id: "viewer-id", username: "viewer" },
    ]);
    const update = jest.fn().mockResolvedValue({});
    const revokeMany = jest.fn().mockResolvedValue({ count: 3 });
    const transaction = {
      user: { findMany, update },
      authSession: { updateMany: revokeMany },
    };
    const prisma = {
      $transaction: jest.fn(async (operation) => operation(transaction)),
    } as unknown as PrismaClient;
    const hash = jest.fn()
      .mockResolvedValueOnce("$argon2id$local-test-hash-admin")
      .mockResolvedValueOnce("$argon2id$local-test-hash-viewer");

    await expect(resetLocalPasswords(prisma, hash)).resolves.toEqual([
      { username: "admin", status: "RESET" },
      { username: "viewer", status: "RESET" },
    ]);
    expect(hash).toHaveBeenCalledTimes(2);
    expect(hash).toHaveBeenNthCalledWith(1, "admin");
    expect(hash).toHaveBeenNthCalledWith(2, "admin");
    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: "admin-id" },
      data: { passwordHash: "$argon2id$local-test-hash-admin", mustChangePassword: false },
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      where: { id: "viewer-id" },
      data: { passwordHash: "$argon2id$local-test-hash-viewer", mustChangePassword: false },
    });
    expect(revokeMany).toHaveBeenCalledWith({
      where: { userId: { in: ["admin-id", "viewer-id"] }, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });
});
