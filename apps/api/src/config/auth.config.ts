const DEFAULT_COOKIE_NAME = "imt_session";
const DEFAULT_SESSION_TTL_HOURS = 12;
const DEFAULT_PASSWORD_MIN_LENGTH = 10;
const DEFAULT_LOGIN_RATE_LIMIT = 10;
const DEFAULT_LOGIN_RATE_WINDOW_MS = 60_000;

function parseInteger(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const rawValue = process.env[name];
  const value = rawValue ? Number.parseInt(rawValue, 10) : fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function parseBoolean(name: string, fallback: boolean): boolean {
  const rawValue = process.env[name];
  if (rawValue === undefined || rawValue === "") {
    return fallback;
  }
  if (rawValue === "true") return true;
  if (rawValue === "false") return false;
  throw new Error(`${name} must be either true or false`);
}

export interface AuthConfig {
  cookieName: string;
  loginRateLimit: number;
  loginRateWindowMs: number;
  passwordMinLength: number;
  secureCookie: boolean;
  sessionSecret: string;
  sessionTtlHours: number;
}

export function getAuthConfig(): AuthConfig {
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters");
  }

  const cookieName = process.env.SESSION_COOKIE_NAME ?? DEFAULT_COOKIE_NAME;
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) {
    throw new Error("SESSION_COOKIE_NAME contains unsupported characters");
  }

  return {
    cookieName,
    loginRateLimit: parseInteger(
      "LOGIN_RATE_LIMIT_MAX",
      DEFAULT_LOGIN_RATE_LIMIT,
      1,
      100,
    ),
    loginRateWindowMs: parseInteger(
      "LOGIN_RATE_LIMIT_WINDOW_MS",
      DEFAULT_LOGIN_RATE_WINDOW_MS,
      1_000,
      3_600_000,
    ),
    passwordMinLength: parseInteger(
      "PASSWORD_MIN_LENGTH",
      DEFAULT_PASSWORD_MIN_LENGTH,
      10,
      128,
    ),
    secureCookie: parseBoolean(
      "SESSION_COOKIE_SECURE",
      process.env.NODE_ENV === "production",
    ),
    sessionSecret,
    sessionTtlHours: parseInteger(
      "SESSION_TTL_HOURS",
      DEFAULT_SESSION_TTL_HOURS,
      1,
      720,
    ),
  };
}
