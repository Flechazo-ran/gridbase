import { requireLegacyMigrationDisposableDatabase } from "./migration-dry-run.writer";

describe("Legacy migration disposable database guard", () => {
  it("allows only explicitly named Legacy migration preview/dryrun databases", () => {
    expect(requireLegacyMigrationDisposableDatabase("postgresql://u:p@localhost:5432/internal_multitable_legacy_migration_preview?schema=public")).toBe("internal_multitable_legacy_migration_preview");
    expect(requireLegacyMigrationDisposableDatabase("postgresql://u:p@localhost:5432/internal_multitable_legacy_migration_dryrun?schema=public")).toBe("internal_multitable_legacy_migration_dryrun");
    expect(() => requireLegacyMigrationDisposableDatabase("postgresql://u:p@localhost:5432/internal_multitable?schema=public")).toThrow("LEGACY_MIGRATION_DISPOSABLE_DATABASE_REQUIRED");
  });
});
