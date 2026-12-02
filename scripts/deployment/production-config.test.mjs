import assert from "node:assert/strict";
import test from "node:test";
import { assertProductionTarget, assertRestorableTargetDatabase } from "../backup/restore-policy.mjs";
import { resolveProductionConfig } from "./production-config.mjs";

const productionCompose = {
  services: {
    postgres: { environment: { POSTGRES_DB: "internal_multitable_prod" } },
    api: {
      environment: { DATABASE_URL: "postgresql://internal_multitable:password@postgres:5432/internal_multitable_prod?schema=public" },
      volumes: [{ type: "volume", source: "attachments_data", target: "/data/attachments" }],
    },
  },
  volumes: { attachments_data: { name: "internal-multitable-prod_attachments_data" } },
};

test("production database and attachment volume come from Compose config", () => {
  assert.deepEqual(resolveProductionConfig(productionCompose), {
    database: "internal_multitable_prod",
    attachmentVolume: "internal-multitable-prod_attachments_data",
  });
});

test("wrong explicit production target is rejected before restore", () => {
  assert.throws(
    () => assertProductionTarget("internal_multitable", "internal_multitable_prod", { envFile: ".env.production", composeFile: "docker-compose.prod.yml" }),
    (error) => error.code === "RESTORE_TARGET_DB_MISMATCH" && error.message.includes("internal_multitable_prod"),
  );
});

test("backup source database never substitutes for the production target", () => {
  const manifestSource = "internal_multitable";
  const configured = resolveProductionConfig(productionCompose).database;
  assert.equal(assertProductionTarget(undefined, configured), "internal_multitable_prod");
  assert.notEqual(manifestSource, configured);
});

test("reserved databases are never restorable targets", () => {
  for (const database of ["postgres", "template0", "template1"]) {
    assert.throws(() => assertRestorableTargetDatabase(database), (error) => error.code === "RESTORE_TARGET_RESERVED");
  }
});
