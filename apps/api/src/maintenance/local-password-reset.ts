import type { PrismaClient } from "../generated/prisma/client";
import { hashPassword } from "../modules/auth/auth.crypto";

export const LOCAL_PASSWORD_RESET_BLOCKED = "BLOCKED_UNSAFE_PASSWORD_RESET_TARGET";
export const LOCAL_PASSWORD_RESET_DATABASE = "internal_multitable";
export const LOCAL_PASSWORD_RESET_PASSWORD = "admin";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export interface LocalResetTarget {
  databaseUrl: string | undefined;
  dockerTargetVerified: boolean;
  nodeEnv: string | undefined;
}

export interface LocalPasswordResetResult {
  username: string;
  status: "RESET";
}

export function assertSafeLocalPasswordResetTarget(target: LocalResetTarget): URL {
  if (target.nodeEnv?.toLowerCase() === "production") {
    throw new Error(`${LOCAL_PASSWORD_RESET_BLOCKED}: NODE_ENV is production`);
  }
  if (!target.databaseUrl) {
    throw new Error(`${LOCAL_PASSWORD_RESET_BLOCKED}: DATABASE_URL is missing`);
  }

  let url: URL;
  try {
    url = new URL(target.databaseUrl);
  } catch {
    throw new Error(`${LOCAL_PASSWORD_RESET_BLOCKED}: DATABASE_URL is invalid`);
  }

  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !LOCAL_HOSTS.has(url.hostname) ||
    database !== LOCAL_PASSWORD_RESET_DATABASE ||
    !target.dockerTargetVerified
  ) {
    throw new Error(
      `${LOCAL_PASSWORD_RESET_BLOCKED}: expected local Docker database ${LOCAL_PASSWORD_RESET_DATABASE}`,
    );
  }
  return url;
}

export async function resetLocalPasswords(
  prisma: PrismaClient,
  passwordHashFactory: (password: string) => Promise<string> = hashPassword,
): Promise<LocalPasswordResetResult[]> {
  return prisma.$transaction(async (transaction) => {
    const users = await transaction.user.findMany({
      where: { deletedAt: null, status: "active" },
      orderBy: [{ isAdmin: "desc" }, { username: "asc" }],
      select: { id: true, username: true },
    });
    const userIds = users.map((user) => user.id);
    const passwordHashes = await Promise.all(
      users.map(() => passwordHashFactory(LOCAL_PASSWORD_RESET_PASSWORD)),
    );
    await Promise.all(users.map((user, index) => transaction.user.update({
      where: { id: user.id },
      data: { passwordHash: passwordHashes[index]!, mustChangePassword: false },
    })));
    await transaction.authSession.updateMany({
      where: { userId: { in: userIds }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return users.map(({ username }) => ({ username, status: "RESET" as const }));
  });
}
