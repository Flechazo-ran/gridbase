export type LegacyTableClassification =
  | "SOURCE_OF_TRUTH"
  | "MIRROR"
  | "REFERENCE"
  | "IMPORT_HELPER"
  | "DEPRECATED"
  | "UNKNOWN";

export type RecordClassification = "FORMAL" | "TEST" | "UNKNOWN";
export type MigrationRowStatus = "READY" | "REVIEW" | "EXCLUDED";
export type LegacyFieldDisposition =
  | "MAPPED"
  | "IGNORE"
  | "REFERENCE_ONLY"
  | "DERIVED"
  | "DEPRECATED"
  | "UNMAPPED_FIELD";

export interface LegacySourceFingerprint {
  absolutePath: string;
  size: number;
  modifiedAt: string;
  modifiedAtEpochMs: number;
  sha256: string;
  format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT";
}

export interface LegacyCell {
  value?: unknown;
  modifiedTime?: unknown;
  modifiedUser?: unknown;
}

export interface LegacyRecord {
  id: string;
  cells: Record<string, LegacyCell | null>;
}

export interface LegacyField {
  id: string;
  name: string;
  type: number;
  property: Record<string, unknown>;
  isPrimary: boolean;
}

export interface LegacyView {
  id: string;
  name: string;
  type: number;
  property: Record<string, unknown>;
}

export interface LegacyTableSnapshot {
  id: string;
  name: string;
  primaryFieldId: string;
  fields: LegacyField[];
  views: LegacyView[];
  records: LegacyRecord[];
  recordMeta: Record<string, unknown>;
  schemaVersion: number | null;
  revision: number | null;
}

export interface LegacyAutomationSummary {
  id: string;
  triggerName: string;
  status: unknown;
  deleted: boolean;
  nodeSchemaPresent: boolean;
}

export interface LegacyFormSummary {
  tableId: string;
  viewId: string;
  shareType: unknown;
}

export interface LegacySnapshot {
  fingerprint: LegacySourceFingerprint;
  base: {
    name: string;
    timezone: string;
    schemaVersion: number | null;
    signaturePresent: boolean;
  };
  tables: LegacyTableSnapshot[];
  automations: LegacyAutomationSummary[];
  forms: LegacyFormSummary[];
  extraInfoKeys: string[];
}

export interface NormalizedValue {
  raw: string;
  normalized: string;
  rules: string[];
}

export interface MigrationIssue {
  code: string;
  severity: "WARNING" | "REVIEW" | "ERROR";
  entityType: "CONTRACT" | "PARTICIPANT" | "TABLE" | "FIELD" | "SOURCE";
  sourceTableId?: string;
  sourceRecordId?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface LegacyFieldAudit {
  sourceTableId: string;
  sourceTableName: string;
  sourceFieldId: string;
  sourceFieldName: string;
  legacyType: number;
  disposition: LegacyFieldDisposition;
  targetTable: string | null;
  targetField: string | null;
  reason: string;
  nonblankCount: number;
  sampleSanitized: string[];
}

export interface MappedContract {
  sourceTableId: string;
  sourceRecordId: string;
  sourceRecordFingerprint: string;
  classification: RecordClassification;
  classificationEvidence: string[];
  classificationReason: string;
  status: MigrationRowStatus;
  raw: {
    customerUnit: string;
    standardName: string;
    signedDate: unknown;
    contractAmount: unknown;
    paidAmount: unknown;
    contractContact: string;
    phone: string;
    email: string;
    notes: string;
  };
  target: {
    customerUnit: string;
    standardName: string;
    signedDate: string | null;
    contractAmount: number | null;
    paidAmount: number | null;
    contractContact: string | null;
    phone: string | null;
    email: string | null;
    notes: string | null;
  };
  normalizationRules: string[];
  attachmentCount: number;
  issues: MigrationIssue[];
}

export interface MappedParticipant {
  sourceTableId: string;
  sourceRecordId: string;
  sourceRecordFingerprint: string;
  classification: RecordClassification;
  classificationEvidence: string[];
  classificationReason: string;
  status: MigrationRowStatus;
  raw: {
    standardName: string;
    participantUnit: string;
    participantOrder: unknown;
    importBatch: string;
    notes: string;
  };
  target: {
    standardName: string;
    participantUnit: string;
    participantOrder: number | null;
    notes: string | null;
  };
  matchedContractSourceRecordIds: string[];
  normalizationRules: string[];
  issues: MigrationIssue[];
}

export interface RecordClassificationDecision {
  classification: RecordClassification;
  evidence: string[];
  reason: string;
}

export type ParticipantOrderSource =
  | "LEGACY_HELPER_DETERMINISTIC"
  | "HUMAN_APPROVED_APPEND"
  | "SINGLE_MIGRATED_RECORD_CANONICAL_ORDER";

export type MigrationResolutionDecision =
  | {
    manualReviewItemId: string;
    decision: "KEEP_AS_CONTRACT_FIELD";
    sourceFieldId: string;
    targetField: "合同联系人" | "电话" | "邮箱";
    evidence: string;
  }
  | {
    manualReviewItemId: string;
    decision: "APPROVE_EVIDENCE_BASED_CLASSIFICATION";
    expectedFormal: number;
    expectedTest: number;
    expectedUnknown: number;
    evidence: string;
  }
  | {
    manualReviewItemId: string;
    decision: "SET_PARTICIPANT_ORDER";
    sourceRecordId: string;
    order: number;
    orderSource: ParticipantOrderSource;
    evidence: string;
  };

export interface MigrationResolutionFile {
  sourceFingerprint: string;
  mappingVersion: string;
  targetSchemaFingerprint: string;
  decisionVersion: string;
  generatedAt: string;
  approvedAt: string;
  expectedCounts: MigrationExpectedCounts;
  relationExpectation: MigrationRelationExpectationRevision;
  decisions: MigrationResolutionDecision[];
}

export interface MigrationExpectedCounts {
  formalContracts: number;
  testContracts: number;
  unknownContracts: number;
  readyContracts: number;
  readyParticipants: number;
  participantsWithNoContract: number;
  participantsWithOneContract: number;
  participantsWithMultipleContracts: number;
  activeRelationEdges: number;
  contractContactNonblank: number;
  phoneNonblank: number;
  emailNonblank: number;
}

export interface MigrationRelationExpectationRevision {
  status: "RELATION_EXPECTATION_REVISED";
  reason: string;
  provisional: {
    participantsWithNoContract: number;
    participantsWithOneContract: number;
    participantsWithMultipleContracts: number;
    activeRelationEdges: number;
  };
  approved: {
    participantsWithNoContract: number;
    participantsWithOneContract: number;
    participantsWithMultipleContracts: number;
    activeRelationEdges: number;
  };
  normalizationDerivedNewExactMatches: number;
  normalizationDerivedParticipantSourceRecordIds: string[];
}

export interface LegacyTableAssessment {
  id: string;
  name: string;
  classification: LegacyTableClassification;
  reason: string;
  recordCount: number;
}

export interface MigrationPreview {
  mappingVersion: string;
  sourceFingerprint: LegacySourceFingerprint;
  targetSchemaFingerprint: string;
  migrationRunId: string;
  resolutionFingerprint: string | null;
  decisionVersion: string | null;
  resolutionApplied: boolean;
  expectedCounts: MigrationExpectedCounts | null;
  relationExpectation: MigrationRelationExpectationRevision | null;
  status: "PREVIEW_READY" | "PREVIEW_READY_WITH_MANUAL_REVIEW";
  tableAssessments: LegacyTableAssessment[];
  contracts: MappedContract[];
  participants: MappedParticipant[];
  issues: MigrationIssue[];
  counts: {
    sourceTables: number;
    sourceRecords: number;
    contractsReady: number;
    contractsReview: number;
    contractsExcluded: number;
    participantsReady: number;
    participantsReview: number;
    participantsExcluded: number;
    participantsWithNoContract: number;
    participantsWithOneContract: number;
    participantsWithMultipleContracts: number;
    manualReviewItems: number;
  };
}

export interface DryRunVerification {
  migrationRunId: string;
  mappingVersion: string;
  resolutionFingerprint: string;
  databaseName: string;
  sourceFingerprint: LegacySourceFingerprint;
  targetSchemaFingerprint: string;
  contractsCreated: number;
  participantsCreated: number;
  relationEdgesCreated: number;
  auditRowsCreated: number;
  contractSourceTraces: number;
  participantSourceTraces: number;
  contractContactNonblank: number;
  phoneNonblank: number;
  emailNonblank: number;
  participantsWithNoContract: number;
  participantsWithOneContract: number;
  participantsWithMultipleContracts: number;
  participantOrderComplete: boolean;
  relationRowsVerified: number;
  signedViewRows: number;
  unsignedViewRows: number;
  businessViewsVerified: boolean;
  activeBusinessTables: number;
  forbiddenPhysicalTables: string[];
  formulaValuesPersisted: number;
  relationValuesPersisted: number;
  rollupValuesPersisted: number;
  status: "PASS" | "FAIL";
  differences: string[];
}

export interface FormalMigrationBackupEvidence {
  path: string;
  size: number;
  sha256: string;
  restoreListStatus: "PASS";
  testRestoreStatus: "PASS" | "NOT_RUN";
}

export interface FormalMigrationVerification {
  migrationRunId: string;
  mappingVersion: string;
  resolutionFingerprint: string;
  sourceFingerprint: string;
  targetSchemaFingerprint: string;
  databaseName: string;
  committedAt: string;
  backup: FormalMigrationBackupEvidence;
  contractsCreated: number;
  participantsCreated: number;
  relationEdgesCreated: number;
  contractSourceTraces: number;
  participantSourceTraces: number;
  contractContactNonblank: number;
  phoneNonblank: number;
  emailNonblank: number;
  participantsWithNoContract: number;
  participantsWithOneContract: number;
  participantsWithMultipleContracts: number;
  participantOrderComplete: boolean;
  relationRowsVerified: number;
  signedViewRows: number;
  unsignedViewRows: number;
  businessViewCounts: Record<string, number>;
  recordCreateAudits: number;
  migrationSummaryAudits: number;
  sensitiveAuditMetadataFound: boolean;
  formulaValuesPersisted: number;
  relationValuesPersisted: number;
  rollupValuesPersisted: number;
  expectedResultFingerprint: string;
  actualResultFingerprint: string;
  resultFingerprintMatches: boolean;
  unexpectedRecords: number;
  deletedContracts: number;
  deletedParticipants: number;
  duplicateRetryRejected: boolean;
  status: "PASS" | "FAIL";
  differences: string[];
}

export interface FormalMigrationCommitInput {
  mode: string | undefined;
  confirmation: string | undefined;
  expectedDatabaseName: string | undefined;
  backup: FormalMigrationBackupEvidence;
  migrationCodeGitCommit: string;
}
