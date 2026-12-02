import { execFileSync } from "node:child_process";

export default function globalTeardown(): void {
  if (
    process.env.TEST_E2E_DISPOSABLE_DATABASE === "true" ||
    process.env.TEST_E2E_SKIP_FIXTURES === "true"
  ) {
    return;
  }
  execFileSync(
    "pnpm",
    ["--filter", "@internal-multitable/api", "e2e:fixtures", "cleanup"],
    { stdio: "inherit" },
  );
}
