export function assertRestorableTargetDatabase(database) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(database ?? "")) {
    const error = new Error("restore target database is not a safe PostgreSQL identifier");
    error.code = "BACKUP_INVALID_IDENTIFIER";
    throw error;
  }
  if (["postgres", "template0", "template1"].includes(database)) {
    const error = new Error(`restore target database is reserved: ${database}`);
    error.code = "RESTORE_TARGET_RESERVED";
    throw error;
  }
  return database;
}

export function assertProductionTarget(requested, configured, context = {}) {
  if (requested && requested !== configured) {
    const error = new Error(JSON.stringify({
      requestedTargetDb: requested,
      configuredProductionDb: configured,
      ...context,
    }));
    error.code = "RESTORE_TARGET_DB_MISMATCH";
    throw error;
  }
  return configured;
}
