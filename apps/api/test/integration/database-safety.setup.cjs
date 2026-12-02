const { resolve } = require("node:path");

require("dotenv").config({
  path: resolve(__dirname, "../../../../.env"),
  override: false,
  quiet: true,
});

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("Integration tests require DATABASE_URL");
}

const database = new URL(databaseUrl).pathname.replace(/^\/+/, "");

if (database === "internal_multitable") {
  throw new Error(
    "Integration tests must use a disposable database, not internal_multitable",
  );
}
