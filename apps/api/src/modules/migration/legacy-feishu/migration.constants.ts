import { createHash } from "node:crypto";

import {
  CUSTOMER_CONTRACT_STANDARD,
  contractFields,
  participantFields,
} from "@internal-multitable/business-configs-customer-contract-standard";

export const LEGACY_MIGRATION_MAPPING_VERSION = "legacy-migration-v2";
export const DEFAULT_LEGACY_SOURCE = "private/legacy-feishu/客户合同与标准参编管理.base";
export const DEFAULT_LEGACY_MIGRATION_REPORT_DIR = "reports/legacy_migration";
export const DEFAULT_LEGACY_MIGRATION_RESOLUTION = "private/migration/legacy_migration-resolutions.json";
export const UNRESOLVED_RESOLUTION_FINGERPRINT = "UNRESOLVED";

export const FORMAL_MIGRATION_LOCK = {
  sourceFingerprint: "15da7ce4bee1ecb640e32e0169ea09f7593a02ec1d7d5a2b7a71decfd691e3b2",
  mappingVersion: "legacy-migration-v2",
  targetSchemaFingerprint: "bc0246f93c28d723185ab688e7cad73aa4cf66a1af6985484d858ca35a7839ae",
  resolutionFingerprint: "4fea5bef1e15bfe17b9a3533893dfc1195de2da8ae09a90b53a29943bccca598",
  migrationRunId: "43ca09851a85b79fcba1cb2a8141f8b505c68b849fc05117008a7923072f9a5f",
  counts: {
    contracts: 30,
    participants: 28,
    relations: 11,
    participantsWithNoContract: 17,
    participantsWithOneContract: 11,
    participantsWithMultipleContracts: 0,
    contractContactNonblank: 30,
    phoneNonblank: 30,
    emailNonblank: 29,
    formalContracts: 30,
    testContracts: 0,
    unknownContracts: 0,
  },
} as const;

export const LEGACY_TABLE_NAMES = {
  contracts: "客户合同信息表",
  customerMirror: "客户管理表",
  contractMirror: "合同管理表",
  standards: "标准库",
  units: "单位基础库",
  participants: "标准参编情况表",
  participantImport: "参编名单导入表",
} as const;

export const TARGET_SCHEMA_FINGERPRINT = createHash("sha256")
  .update(JSON.stringify({
    tables: CUSTOMER_CONTRACT_STANDARD.tables,
    views: CUSTOMER_CONTRACT_STANDARD.views,
    deprecatedFieldNames: CUSTOMER_CONTRACT_STANDARD.deprecatedFieldNames,
    contractFields,
    participantFields,
  }))
  .digest("hex");

export function migrationRunId(sourceSha256: string, resolutionFingerprint: string): string {
  return createHash("sha256")
    .update(`${sourceSha256}\n${LEGACY_MIGRATION_MAPPING_VERSION}\n${TARGET_SCHEMA_FINGERPRINT}\n${resolutionFingerprint}`)
    .digest("hex");
}
