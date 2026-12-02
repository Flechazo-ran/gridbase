import { execFileSync } from "node:child_process";

export default function globalSetup(): void {
  if (process.env.TEST_E2E_SKIP_FIXTURES === "true") return;
  execFileSync(
    "pnpm",
    ["--filter", "@gridbase/api", "e2e:fixtures", "setup"],
    { stdio: "inherit" },
  );
}
