import { createHmac, randomBytes } from "node:crypto";

import argon2 from "argon2";

export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  try {
    return await argon2.verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function validatePasswordLength(
  password: string,
  minimumLength: number,
): string | null {
  if (password.length < minimumLength) {
    return `新密码长度不能少于 ${minimumLength} 个字符`;
  }
  if (password.length > 128) {
    return "新密码长度不能超过 128 个字符";
  }
  return null;
}

export function createSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string, secret: string): string {
  return createHmac("sha256", secret).update(token).digest("hex");
}
