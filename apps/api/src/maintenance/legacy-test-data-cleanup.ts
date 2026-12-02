export const LEGACY_CLEANUP_BLOCKED = "BLOCKED_UNSAFE_CLEANUP_TARGET";
export const LEGACY_CLEANUP_DATABASE = "internal_multitable";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export interface LegacyCleanupTarget {
  databaseUrl: string | undefined;
  dockerTargetVerified: boolean;
  nodeEnv: string | undefined;
}

export function assertSafeLegacyCleanupTarget(target: LegacyCleanupTarget): URL {
  if (target.nodeEnv?.toLowerCase() === "production") {
    throw new Error(`${LEGACY_CLEANUP_BLOCKED}: NODE_ENV is production`);
  }
  if (!target.databaseUrl) {
    throw new Error(`${LEGACY_CLEANUP_BLOCKED}: DATABASE_URL is missing`);
  }

  let url: URL;
  try {
    url = new URL(target.databaseUrl);
  } catch {
    throw new Error(`${LEGACY_CLEANUP_BLOCKED}: DATABASE_URL is invalid`);
  }

  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (
    !["postgres:", "postgresql:"].includes(url.protocol)
    || !LOCAL_HOSTS.has(url.hostname)
    || database !== LEGACY_CLEANUP_DATABASE
    || !target.dockerTargetVerified
  ) {
    throw new Error(
      `${LEGACY_CLEANUP_BLOCKED}: expected verified local Docker database ${LEGACY_CLEANUP_DATABASE}`,
    );
  }
  return url;
}
