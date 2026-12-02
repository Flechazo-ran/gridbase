import type { CookieOptions } from "express";

import type { AuthConfig } from "../../config/auth.config";
import type { AuthenticatedRequest } from "./auth.types";

export function getSessionCookie(
  request: AuthenticatedRequest,
  cookieName: string,
): string | undefined {
  const value: unknown = request.cookies[cookieName];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function getSessionCookieOptions(
  config: AuthConfig,
  expiresAt?: Date,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: config.secureCookie,
    path: "/",
    ...(expiresAt ? { expires: expiresAt } : {}),
  };
}
