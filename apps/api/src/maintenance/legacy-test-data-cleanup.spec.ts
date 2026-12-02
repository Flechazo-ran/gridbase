import {
  assertSafeLegacyCleanupTarget,
  LEGACY_CLEANUP_BLOCKED,
} from "./legacy-test-data-cleanup";

describe("local legacy test data cleanup", () => {
  it.each([
    { nodeEnv: "production", databaseUrl: "postgresql://user:pass@localhost:5432/internal_multitable", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@database.example/internal_multitable", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@localhost/other_database", dockerTargetVerified: true },
    { nodeEnv: "development", databaseUrl: "postgresql://user:pass@localhost/internal_multitable", dockerTargetVerified: false },
  ])("rejects an unsafe cleanup target %#", (target) => {
    expect(() => assertSafeLegacyCleanupTarget(target)).toThrow(LEGACY_CLEANUP_BLOCKED);
  });

  it("accepts only the verified local Docker development database", () => {
    expect(assertSafeLegacyCleanupTarget({
      nodeEnv: "development",
      databaseUrl: "postgresql://user:pass@127.0.0.1:5432/internal_multitable?schema=public",
      dockerTargetVerified: true,
    }).pathname).toBe("/internal_multitable");
  });
});
