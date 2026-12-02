import assert from "node:assert/strict";
import test from "node:test";
import { assertProductionTarget, assertRestorableTargetDatabase } from "../backup/restore-policy.mjs";
import { resolveProductionConfig } from "./production-config.mjs";

const productionCompose = {
  services: {
    postgres: { environment: { POSTGRES_DB: "gridbase_prod" } },
    api: {
      environment: { DATABASE_URL: "postgresql://gridbase:password@postgres:5432/gridbase_prod?schema=public" },
      volumes: [{ type: "volume", source: "attachments_data", target: "/data/attachments" }],
    },
  },
  volumes: { attachments_data: { name: "gridbase-prod_attachments_data" } },
};

test("production database and attachment volume come from Compose config", () => {
  assert.deepEqual(resolveProductionConfig(productionCompose), {
    database: "gridbase_prod",
    attachmentVolume: "gridbase-prod_attachments_data",
  });
});

test("wrong explicit production target is rejected before restore", () => {
  assert.throws(
    () => assertProductionTarget("gridbase", "gridbase_prod", { envFile: ".env.production", composeFile: "docker-compose.prod.yml" }),
    (error) => error.code === "RESTORE_TARGET_DB_MISMATCH" && error.message.includes("gridbase_prod"),
  );
});

test("backup source database never substitutes for the production target", () => {
  const manifestSource = "gridbase";
  const configured = resolveProductionConfig(productionCompose).database;
  assert.equal(assertProductionTarget(undefined, configured), "gridbase_prod");
  assert.notEqual(manifestSource, configured);
});

test("reserved databases are never restorable targets", () => {
  for (const database of ["postgres", "template0", "template1"]) {
    assert.throws(() => assertRestorableTargetDatabase(database), (error) => error.code === "RESTORE_TARGET_RESERVED");
  }
});
