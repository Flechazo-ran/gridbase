import { resolveSourceVersion } from "../deployment/source-version.mjs";

function backupTimestamp(now) {
  return now.toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\.\d{3}Z$/, "");
}

export async function resolveBackupIdentity(sourceRoot, now = new Date()) {
  const version = await resolveSourceVersion(sourceRoot);
  return {
    appGitCommit: version.commit,
    backupId: `${backupTimestamp(now)}-${version.imageTag}`,
  };
}
