import { parseParticipantList, normalizeMatchText } from "../../business/customer-contract-standard/participant-parser";
import { LEGACY_TABLE_NAMES } from "./migration.constants";
import { normalizeEntityText, normalizedMatchKey, richText } from "./legacy-normalizer";
import type {
  LegacyCell,
  LegacyField,
  LegacyRecord,
  LegacySnapshot,
  LegacyTableSnapshot,
  MappedParticipant,
  MigrationPreview,
} from "./migration.types";

export interface ParticipantOrderReviewRow {
  sourceRecordId: string;
  legacyRowPosition: number;
  participantUnit: string;
  participantUnitRaw: string;
  legacyOrder: unknown;
  legacyCreatedAt: string | null;
  legacyModifiedAt: string | null;
  importBatch: string | null;
  unitReferenceName: string | null;
  unitReferenceStatus: "EXACT_NORMALIZED" | "NOT_FOUND" | "AMBIGUOUS";
  importHelperOrder: number | null;
  helperEvidence: Array<{ helperRecordId: string; helperBatch: string; helperRowPosition: number; position: number | null }>;
  notes: string;
  matchedContractCount: number;
  proposedOrder: number | null;
  resolvedOrder: number | null;
  resolvedOrderSource: string | null;
  differenceReason: string;
  status: "EXACT" | "NORMALIZED_EXACT" | "MANUAL_REQUIRED";
}

export interface ImportHelperReview {
  sourceRecordId: string;
  standardName: string;
  helperBatch: string;
  helperBatchOrderKey: number | null;
  explicitBatchOrderMetadata: boolean;
  sourceRowPosition: number;
  createdAt: string | null;
  modifiedAt: string | null;
  recordMetaEvidence: string;
  rawParticipantsText: string;
  parserStatus: "PASS" | "ERROR";
  parserErrorCode: string | null;
  parsedParticipants: Array<{ name: string; order: number }>;
  missingParticipants: string[];
  extraParticipants: string[];
  duplicateParticipants: string[];
  spellingNormalizationDifferences: Array<{ helperName: string; participationName: string }>;
  normalizedNameMismatch: boolean;
  exactNormalizedSet: boolean;
}

interface ImportHelperSource {
  sourceRecordId: string;
  standardName: string;
  helperBatch: string;
  helperBatchOrderKey: number | null;
  explicitBatchOrderMetadata: boolean;
  sourceRowPosition: number;
  createdAt: string | null;
  modifiedAt: string | null;
  recordMetaEvidence: string;
  rawParticipantsText: string;
}

interface LegacyRecordEvidence {
  sourceRowPosition: number;
  createdAt: string | null;
  modifiedAt: string | null;
  recordMetaEvidence: string;
}

export interface ParticipantOrderReviewGroup {
  standardName: string;
  recordCount: number;
  sourceOrderCompleteSequence: boolean;
  sourceOrderReason: string;
  helperReviews: ImportHelperReview[];
  combinedHelperCoverage: {
    parsedParticipantCount: number;
    missingParticipants: string[];
    extraParticipants: string[];
    duplicateParticipants: string[];
    exactNormalizedSet: boolean;
  };
  rows: ParticipantOrderReviewRow[];
  missingParticipant: boolean;
  extraParticipant: boolean;
  duplicateParticipant: boolean;
  spellingMismatch: boolean;
  normalizedNameMismatch: boolean;
  helperListOneToOne: boolean;
  deterministicOrderRecoveryAvailable: boolean;
  helperMetadataAnalysis: {
    overlap: boolean;
    duplicate: boolean;
    sharedParticipant: boolean;
    explicitBatchOrderMetadata: boolean;
    createdAtOrderMetadata: boolean;
    sourceRowPositionMetadata: boolean;
    batchOrderDeterminable: boolean;
    coveredParticipantNames: string[];
    uncoveredParticipantNames: string[];
    knownPartialOrders: string[];
    notes: string[];
  };
  manualProposal: {
    available: boolean;
    unit: string | null;
    reason: string;
    risk: string;
  };
  resolutionStatus: "DETERMINISTIC_ORDER_RECOVERY_AVAILABLE" | "MANUAL_ORDER_DECISION_REQUIRED";
}

export interface RelationReadinessReview {
  rows: Array<{
    sourceRecordId: string;
    standardName: string;
    participantUnit: string;
    orderStatus: "VALID" | "REVIEW_REQUIRED";
    readiness: "READY" | "WITHHELD";
    matchedContractCount: number;
  }>;
  zeroContract: number;
  oneContract: number;
  multipleContracts: number;
  readyRelationEdges: number;
  oneContractRowsWithheld: number;
  allOneContractRowsWithheld: boolean;
  blockingIssues: string[];
}

export interface ContactFieldReview {
  fieldName: "合同联系人" | "电话" | "邮箱";
  nonblankCount: number;
  distinctCount: number;
  customerUnitsWithMultipleValues: Array<{ customerUnit: string; distinctValueCount: number }>;
  distributionAssessment: "CONTRACT_LEVEL_EVIDENCE" | "CUSTOMER_LEVEL_COMPATIBLE_NOT_PROVEN";
  evidence: string;
}

export interface HumanReviewPackage {
  sourceFingerprint: string;
  resolutionApplied: boolean;
  resolutionFingerprint: string | null;
  relationExpectation: MigrationPreview["relationExpectation"];
  participantOrder: {
    reviewRecordCount: number;
    groups: ParticipantOrderReviewGroup[];
  };
  relationReadiness: RelationReadinessReview;
  classification: {
    formal: number;
    test: number;
    unknown: number;
    historicalComparison: "NONE_FOUND";
    historicalComparisonReason: string;
    rows: Array<{
      sourceRecordId: string;
      customerUnit: string;
      standardName: string;
      classification: string;
      evidence: string[];
      reason: string;
    }>;
  };
  contacts: ContactFieldReview[];
  readiness: {
    blockingIssues: string[];
    manualReviewItems: number;
    humanDecisionTopics: number;
    confirmedDecisionTopics: number;
    unresolvedHumanDecisionTopics: number;
    canCommit: "YES" | "MANUAL_REVIEW_REQUIRED" | "NO";
    formalMigrationCommit: "NOT_STARTED";
  };
}

export class HumanReviewBuilder {
  build(snapshot: LegacySnapshot, preview: MigrationPreview): HumanReviewPackage {
    const participantOrder = this.participantOrderReview(snapshot, preview);
    const relationReadiness = this.relationReadinessReview(preview);
    const contacts = this.contactReview(snapshot, preview);
    const classification = {
      formal: preview.contracts.filter((row) => row.classification === "FORMAL").length,
      test: preview.contracts.filter((row) => row.classification === "TEST").length,
      unknown: preview.contracts.filter((row) => row.classification === "UNKNOWN").length,
      historicalComparison: "NONE_FOUND" as const,
      historicalComparisonReason: "Tracked sanitized repository notes contain no earlier per-snapshot Formal/Test/Unknown contract statistics to compare.",
      rows: preview.contracts.map((row) => ({
        sourceRecordId: row.sourceRecordId,
        customerUnit: row.target.customerUnit,
        standardName: row.target.standardName,
        classification: row.classification,
        evidence: row.classificationEvidence,
        reason: row.classificationReason,
      })),
    };
    const blockingIssues = [...relationReadiness.blockingIssues];
    const hasContactDecision = contacts.some((field) => field.nonblankCount > 0);
    const hasClassificationDecision = classification.rows.length > 0;
    const humanDecisionTopics = participantOrder.groups.length + Number(hasContactDecision) + Number(hasClassificationDecision);
    const participantDecisionResolved = preview.resolutionApplied && preview.counts.manualReviewItems === 0;
    const confirmedDecisionTopics = Number(hasContactDecision) + Number(hasClassificationDecision) + Number(participantDecisionResolved && participantOrder.groups.length > 0);
    const unresolvedHumanDecisionTopics = participantOrder.groups.length > 0 && !participantDecisionResolved ? 1 : 0;
    return {
      sourceFingerprint: snapshot.fingerprint.sha256,
      resolutionApplied: preview.resolutionApplied,
      resolutionFingerprint: preview.resolutionFingerprint,
      relationExpectation: preview.relationExpectation,
      participantOrder,
      relationReadiness,
      classification,
      contacts,
      readiness: {
        blockingIssues,
        manualReviewItems: preview.counts.manualReviewItems,
        humanDecisionTopics,
        confirmedDecisionTopics,
        unresolvedHumanDecisionTopics,
        canCommit: blockingIssues.length > 0 ? "NO" : unresolvedHumanDecisionTopics > 0 || preview.counts.manualReviewItems > 0 ? "MANUAL_REVIEW_REQUIRED" : "YES",
        formalMigrationCommit: "NOT_STARTED",
      },
    };
  }

  private participantOrderReview(snapshot: LegacySnapshot, preview: MigrationPreview): HumanReviewPackage["participantOrder"] {
    const reviewRows = preview.participants.filter((row) => row.issues.some((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED"));
    if (reviewRows.length === 0) return { reviewRecordCount: 0, groups: [] };
    const groups = new Map<string, MappedParticipant[]>();
    for (const row of reviewRows) {
      const key = normalizedMatchKey(row.target.standardName);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const helpers = this.importHelpers(snapshot);
    const unitNames = this.unitReferenceNames(snapshot);
    const participantTable = this.requiredTable(snapshot, LEGACY_TABLE_NAMES.participants);
    const participantEvidence = this.recordEvidenceIndex(participantTable);
    return {
      reviewRecordCount: reviewRows.length,
      groups: [...groups.values()]
        .map((rows) => this.participantOrderGroup(rows, helpers, unitNames, participantEvidence))
        .sort((left, right) => left.standardName.localeCompare(right.standardName)),
    };
  }

  private participantOrderGroup(
    rows: MappedParticipant[],
    helpers: ImportHelperSource[],
    unitNames: Map<string, string[]>,
    participantEvidence: Map<string, LegacyRecordEvidence>,
  ): ParticipantOrderReviewGroup {
    const standardName = rows[0]?.target.standardName ?? "";
    const participationByKey = new Map(rows.map((row) => [normalizeMatchText(row.target.participantUnit), row]));
    const actualOrders = rows.map((row) => row.target.participantOrder);
    const sortedOrders = actualOrders.filter((value): value is number => value !== null).sort((left, right) => left - right);
    const sourceOrderCompleteSequence = sortedOrders.length === rows.length && sortedOrders.every((value, index) => value === index + 1);
    const helperReviews = helpers
      .filter((helper) => normalizeMatchText(helper.standardName) === normalizeMatchText(standardName))
      .map((helper) => this.importHelperReview(helper, participationByKey));
    const exactHelpers = helperReviews.filter((helper) => helper.exactNormalizedSet);
    const exactOrderKeys = new Set(exactHelpers.map((helper) => helper.parsedParticipants.map((participant) => normalizeMatchText(participant.name)).join("\u0000")));
    const deterministic = exactHelpers.length > 0 && exactOrderKeys.size === 1;
    const selected = deterministic ? exactHelpers[0] ?? null : null;
    const combinedParticipants = helperReviews.flatMap((helper) => helper.parsedParticipants);
    const combinedCounts = new Map<string, { name: string; count: number }>();
    for (const participant of combinedParticipants) {
      const key = normalizeMatchText(participant.name);
      const current = combinedCounts.get(key);
      combinedCounts.set(key, { name: participant.name, count: (current?.count ?? 0) + 1 });
    }
    const combinedMissing = [...participationByKey.entries()].filter(([key]) => !combinedCounts.has(key)).map(([, row]) => row.target.participantUnit);
    const combinedExtra = [...combinedCounts.entries()].filter(([key]) => !participationByKey.has(key)).map(([, value]) => value.name);
    const combinedDuplicates = [...combinedCounts.values()].filter((value) => value.count > 1).map((value) => value.name);
    const combinedExact = helperReviews.length > 0
      && combinedMissing.length === 0
      && combinedExtra.length === 0
      && combinedDuplicates.length === 0
      && combinedCounts.size === participationByKey.size;
    const helperOrder = new Map((selected?.parsedParticipants ?? []).map((participant) => [normalizeMatchText(participant.name), participant.order]));
    const helperName = new Map((selected?.parsedParticipants ?? []).map((participant) => [normalizeMatchText(participant.name), participant.name]));
    const helperEvidenceByKey = new Map<string, Array<{ helperRecordId: string; helperBatch: string; helperRowPosition: number; position: number | null }>>();
    for (const helper of helperReviews) {
      for (const participant of helper.parsedParticipants) {
        const key = normalizeMatchText(participant.name);
        helperEvidenceByKey.set(key, [...(helperEvidenceByKey.get(key) ?? []), {
          helperRecordId: helper.sourceRecordId,
          helperBatch: helper.helperBatch,
          helperRowPosition: helper.sourceRowPosition,
          position: participant.order,
        }]);
      }
    }
    const resultRows = rows.map((row): ParticipantOrderReviewRow => {
      const key = normalizeMatchText(row.target.participantUnit);
      const references = unitNames.get(key) ?? [];
      const proposedOrder = helperOrder.get(key) ?? null;
      const parsedName = helperName.get(key) ?? null;
      const normalizedExact = parsedName !== null && parsedName !== row.target.participantUnit;
      const resolvedIssue = row.issues.find((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED" && issue.details?.resolutionApplied === true);
      return {
        sourceRecordId: row.sourceRecordId,
        legacyRowPosition: participantEvidence.get(row.sourceRecordId)?.sourceRowPosition ?? Number.POSITIVE_INFINITY,
        participantUnit: row.target.participantUnit,
        participantUnitRaw: row.raw.participantUnit,
        legacyOrder: row.raw.participantOrder,
        legacyCreatedAt: null,
        legacyModifiedAt: null,
        importBatch: row.raw.importBatch || null,
        unitReferenceName: references.length === 1 ? references[0]! : null,
        unitReferenceStatus: references.length === 1 ? "EXACT_NORMALIZED" : references.length === 0 ? "NOT_FOUND" : "AMBIGUOUS",
        importHelperOrder: proposedOrder,
        helperEvidence: helperEvidenceByKey.get(key) ?? [],
        notes: row.raw.notes,
        matchedContractCount: row.matchedContractSourceRecordIds.length,
        proposedOrder,
        resolvedOrder: typeof resolvedIssue?.details?.resolvedOrder === "number" ? resolvedIssue.details.resolvedOrder : null,
        resolvedOrderSource: typeof resolvedIssue?.details?.orderSource === "string" ? resolvedIssue.details.orderSource : null,
        differenceReason: deterministic
          ? normalizedExact
            ? "Legacy source order is not a complete 1..N sequence; helper and participation names correspond after frozen normalization."
            : "Legacy source order is not a complete 1..N sequence; helper order provides exact normalized one-to-one correspondence."
          : "No single unambiguous helper order has exact normalized one-to-one correspondence with the final participation set.",
        status: deterministic ? normalizedExact ? "NORMALIZED_EXACT" : "EXACT" : "MANUAL_REQUIRED",
      };
    }).sort((left, right) => (left.resolvedOrder ?? left.proposedOrder ?? Number.POSITIVE_INFINITY) - (right.resolvedOrder ?? right.proposedOrder ?? Number.POSITIVE_INFINITY) || left.legacyRowPosition - right.legacyRowPosition || left.sourceRecordId.localeCompare(right.sourceRecordId));
    for (const row of resultRows) {
      const metadata = participantEvidence.get(row.sourceRecordId);
      if (metadata) {
        row.legacyCreatedAt = metadata.createdAt;
        row.legacyModifiedAt = metadata.modifiedAt;
      }
    }
    const helperKeysByBatch = new Map<string, Set<string>>();
    for (const helper of helperReviews) {
      const keys = new Set(helper.parsedParticipants.map((participant) => normalizeMatchText(participant.name)));
      helperKeysByBatch.set(helper.sourceRecordId, keys);
    }
    const helperKeyCounts = new Map<string, number>();
    for (const helper of helperReviews) for (const participant of helper.parsedParticipants) {
      const key = normalizeMatchText(participant.name);
      helperKeyCounts.set(key, (helperKeyCounts.get(key) ?? 0) + 1);
    }
    const helperOverlap = helperReviews.some((left, index) => helperReviews.slice(index + 1).some((right) => {
      const leftKeys = helperKeysByBatch.get(left.sourceRecordId) ?? new Set<string>();
      const rightKeys = helperKeysByBatch.get(right.sourceRecordId) ?? new Set<string>();
      return [...leftKeys].some((key) => rightKeys.has(key));
    }));
    const metadataKeys = helperReviews.map((helper) => helper.helperBatchOrderKey);
    const hasExplicitBatchOrder = helperReviews.length > 0 && helperReviews.some((helper) => helper.explicitBatchOrderMetadata);
    const batchOrderDeterminable = helperReviews.length > 1 && metadataKeys.every((value): value is number => value !== null) && new Set(metadataKeys).size === metadataKeys.length;
    const createdAtOrderMetadata = helperReviews.length > 0 && helperReviews.every((helper) => helper.createdAt !== null) && new Set(helperReviews.map((helper) => helper.createdAt)).size === helperReviews.length;
    const coveredParticipantNames = [...combinedCounts.values()].filter((value) => participationByKey.has(normalizeMatchText(value.name))).map((value) => value.name);
    const knownPartialOrders = helperReviews.flatMap((helper) => {
      const names = helper.parsedParticipants.map((participant) => participant.name);
      return names.length > 1 ? [`${names.join(" < ")}`] : [];
    });
    if (batchOrderDeterminable) {
      knownPartialOrders.unshift(`helper batch order by explicit key: ${[...helperReviews].sort((left, right) => left.helperBatchOrderKey! - right.helperBatchOrderKey!).map((helper) => helper.helperBatch).join(" < ")}`);
    }
    const manualProposalAvailable = rows.length === 1 && helperReviews.length === 0 && combinedMissing.length === 1;
    return {
      standardName,
      recordCount: rows.length,
      sourceOrderCompleteSequence,
      sourceOrderReason: sourceOrderCompleteSequence
        ? "Legacy participation rows contain a complete unique 1..N sequence."
        : "Legacy participation rows contain missing, duplicate, or non-contiguous order values; current source order cannot be accepted directly.",
      helperReviews,
      combinedHelperCoverage: {
        parsedParticipantCount: combinedParticipants.length,
        missingParticipants: combinedMissing,
        extraParticipants: combinedExtra,
        duplicateParticipants: combinedDuplicates,
        exactNormalizedSet: combinedExact,
      },
      rows: resultRows,
      missingParticipant: combinedMissing.length > 0,
      extraParticipant: combinedExtra.length > 0,
      duplicateParticipant: combinedDuplicates.length > 0 || helperReviews.some((helper) => helper.duplicateParticipants.length > 0),
      spellingMismatch: helperReviews.some((helper) => helper.spellingNormalizationDifferences.length > 0),
      normalizedNameMismatch: combinedMissing.length > 0 || combinedExtra.length > 0,
      helperListOneToOne: deterministic,
      deterministicOrderRecoveryAvailable: deterministic,
      helperMetadataAnalysis: {
        overlap: helperOverlap,
        duplicate: combinedDuplicates.length > 0,
        sharedParticipant: helperOverlap,
        explicitBatchOrderMetadata: hasExplicitBatchOrder,
        createdAtOrderMetadata,
        sourceRowPositionMetadata: helperReviews.length > 0,
        batchOrderDeterminable,
        coveredParticipantNames,
        uncoveredParticipantNames: combinedMissing,
        knownPartialOrders,
        notes: helperReviews.length === 0
          ? ["No matching helper row exists; no helper order, batch, or helper occurrence evidence is available."]
          : [
            "Helper parser positions are valid only within each helper batch.",
            ...(batchOrderDeterminable ? ["Explicit numeric batch-order metadata is unique and sortable."] : ["No unique explicit batch-order metadata establishes a total order across helper batches."]),
          ],
      },
      manualProposal: {
        available: manualProposalAvailable,
        unit: manualProposalAvailable ? rows[0]?.target.participantUnit ?? null : null,
        reason: manualProposalAvailable ? "No other participant or helper occurrence evidence exists for this standard; a single row can be proposed as position 1 for human consideration." : "The helper coverage is incomplete or spans multiple batches, so a complete manual proposal must be supplied by the reviewer.",
        risk: manualProposalAvailable ? "The single-row proposal is not proof that the source standard had no additional participants; it is only a conservative display proposal." : "Choosing an order without resolving missing coverage or cross-batch chronology may change the original participation sequence.",
      },
      resolutionStatus: deterministic ? "DETERMINISTIC_ORDER_RECOVERY_AVAILABLE" : "MANUAL_ORDER_DECISION_REQUIRED",
    };
  }

  private importHelperReview(
    helper: ImportHelperSource,
    participationByKey: Map<string, MappedParticipant>,
  ): ImportHelperReview {
    let parsedParticipants: Array<{ name: string; order: number }> = [];
    let parserErrorCode: string | null = null;
    let duplicateParticipants: string[] = [];
    try {
      parsedParticipants = parseParticipantList(
        helper.standardName,
        helper.rawParticipantsText.replace(/[\t ]*\r?\n[\t ]*/gu, ""),
      ).participants;
    } catch (error) {
      const response = this.apiErrorResponse(error);
      parserErrorCode = typeof response?.code === "string" ? response.code : "PARTICIPANT_INPUT_INVALID";
      const details = this.object(response?.details);
      duplicateParticipants = Array.isArray(details?.duplicates)
        ? details.duplicates.filter((value): value is string => typeof value === "string")
        : [];
    }
    const parsedByKey = new Map(parsedParticipants.map((participant) => [normalizeMatchText(participant.name), participant]));
    const missingParticipants = [...participationByKey.entries()].filter(([key]) => !parsedByKey.has(key)).map(([, row]) => row.target.participantUnit);
    const extraParticipants = [...parsedByKey.entries()].filter(([key]) => !participationByKey.has(key)).map(([, participant]) => participant.name);
    const spellingNormalizationDifferences = [...parsedByKey.entries()].flatMap(([key, participant]) => {
      const row = participationByKey.get(key);
      return row && row.target.participantUnit !== participant.name
        ? [{ helperName: participant.name, participationName: row.target.participantUnit }]
        : [];
    });
    const exactNormalizedSet = parserErrorCode === null
      && parsedByKey.size === parsedParticipants.length
      && parsedByKey.size === participationByKey.size
      && missingParticipants.length === 0
      && extraParticipants.length === 0;
    return {
      sourceRecordId: helper.sourceRecordId,
      standardName: helper.standardName,
      helperBatch: helper.helperBatch,
      helperBatchOrderKey: helper.helperBatchOrderKey,
      explicitBatchOrderMetadata: helper.explicitBatchOrderMetadata,
      sourceRowPosition: helper.sourceRowPosition,
      createdAt: helper.createdAt,
      modifiedAt: helper.modifiedAt,
      recordMetaEvidence: helper.recordMetaEvidence,
      rawParticipantsText: helper.rawParticipantsText,
      parserStatus: parserErrorCode === null ? "PASS" : "ERROR",
      parserErrorCode,
      parsedParticipants,
      missingParticipants,
      extraParticipants,
      duplicateParticipants,
      spellingNormalizationDifferences,
      normalizedNameMismatch: missingParticipants.length > 0 || extraParticipants.length > 0,
      exactNormalizedSet,
    };
  }

  private relationReadinessReview(preview: MigrationPreview): RelationReadinessReview {
    const rows = preview.participants.map((row) => ({
      sourceRecordId: row.sourceRecordId,
      standardName: row.target.standardName,
      participantUnit: row.target.participantUnit,
      orderStatus: row.issues.some((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED" && (issue.severity === "REVIEW" || issue.severity === "ERROR")) ? "REVIEW_REQUIRED" as const : "VALID" as const,
      readiness: row.status === "READY" ? "READY" as const : "WITHHELD" as const,
      matchedContractCount: row.matchedContractSourceRecordIds.length,
    })).sort((left, right) => left.standardName.localeCompare(right.standardName) || (left.matchedContractCount - right.matchedContractCount) || left.sourceRecordId.localeCompare(right.sourceRecordId));
    const oneContractRows = rows.filter((row) => row.matchedContractCount === 1);
    const oneContractRowsWithheld = oneContractRows.filter((row) => row.readiness === "WITHHELD").length;
    const allOneContractRowsWithheld = oneContractRowsWithheld === oneContractRows.length;
    return {
      rows,
      zeroContract: rows.filter((row) => row.matchedContractCount === 0).length,
      oneContract: oneContractRows.length,
      multipleContracts: rows.filter((row) => row.matchedContractCount > 1).length,
      readyRelationEdges: rows.filter((row) => row.readiness === "READY").reduce((sum, row) => sum + row.matchedContractCount, 0),
      oneContractRowsWithheld,
      allOneContractRowsWithheld,
      blockingIssues: preview.resolutionApplied
        ? oneContractRowsWithheld === 0 ? [] : ["MIGRATION_VERIFICATION_INCONSISTENCY"]
        : allOneContractRowsWithheld ? [] : ["MIGRATION_VERIFICATION_INCONSISTENCY"],
    };
  }

  private contactReview(snapshot: LegacySnapshot, preview: MigrationPreview): ContactFieldReview[] {
    const table = snapshot.tables.find((candidate) => candidate.name === LEGACY_TABLE_NAMES.contracts);
    if (!table) return (["合同联系人", "电话", "邮箱"] as const).map((fieldName) => ({
      fieldName,
      nonblankCount: 0,
      distinctCount: 0,
      customerUnitsWithMultipleValues: [],
      distributionAssessment: "CUSTOMER_LEVEL_COMPATIBLE_NOT_PROVEN",
      evidence: "No Legacy contract rows were present in this report fixture.",
    }));
    const customerBySource = new Map(preview.contracts.map((row) => [row.sourceRecordId, row.target.customerUnit]));
    return (["合同联系人", "电话", "邮箱"] as const).map((fieldName) => {
      const field = this.requiredField(table, fieldName);
      const entries = table.records.flatMap((record) => {
        const value = this.valueText(this.cellValue(record, field));
        const customerUnit = customerBySource.get(record.id) ?? "";
        return value && customerUnit ? [{ customerUnit, value, key: normalizedMatchKey(value) }] : [];
      });
      const valuesByCustomer = new Map<string, { customerUnit: string; values: Set<string> }>();
      for (const entry of entries) {
        const customerKey = normalizedMatchKey(entry.customerUnit);
        const group = valuesByCustomer.get(customerKey) ?? { customerUnit: entry.customerUnit, values: new Set<string>() };
        group.values.add(entry.key);
        valuesByCustomer.set(customerKey, group);
      }
      const customersWithMultipleValues = [...valuesByCustomer.values()]
        .filter((group) => group.values.size > 1)
        .map((group) => ({ customerUnit: group.customerUnit, distinctValueCount: group.values.size }))
        .sort((left, right) => left.customerUnit.localeCompare(right.customerUnit));
      const contractLevelEvidence = customersWithMultipleValues.length > 0;
      return {
        fieldName,
        nonblankCount: entries.length,
        distinctCount: new Set(entries.map((entry) => entry.key)).size,
        customerUnitsWithMultipleValues: customersWithMultipleValues,
        distributionAssessment: contractLevelEvidence ? "CONTRACT_LEVEL_EVIDENCE" : "CUSTOMER_LEVEL_COMPATIBLE_NOT_PROVEN",
        evidence: contractLevelEvidence
          ? `${customersWithMultipleValues.length} customer unit(s) have multiple distinct values across contract rows, which is direct distribution evidence for retaining the value per contract.`
          : "No customer unit has multiple distinct values in this snapshot. The distribution is compatible with customer-level data, but does not prove ownership semantics.",
      };
    });
  }

  private importHelpers(snapshot: LegacySnapshot): ImportHelperSource[] {
    const table = this.requiredTable(snapshot, LEGACY_TABLE_NAMES.participantImport);
    const standardField = this.requiredField(table, "标准名称");
    const rawField = this.requiredField(table, "原始参编单位名单");
    const batchField = this.requiredField(table, "导入批次号");
    const options = this.optionMap(standardField);
    return table.records.map((record, index) => {
      const standardValue = this.cellValue(record, standardField);
      const standardName = typeof standardValue === "string" ? options.get(standardValue) ?? standardValue : this.valueText(standardValue);
      const batchValue = this.cellValue(record, batchField);
      const batchOrder = this.batchOrderMetadata(batchValue);
      const evidence = this.recordEvidenceIndex(table).get(record.id)!;
      return {
        sourceRecordId: record.id,
        standardName: normalizeEntityText(standardName).normalized,
        helperBatch: this.valueDisplay(batchValue),
        helperBatchOrderKey: batchOrder.orderKey,
        explicitBatchOrderMetadata: batchOrder.explicit,
        sourceRowPosition: index + 1,
        createdAt: evidence.createdAt,
        modifiedAt: evidence.modifiedAt,
        recordMetaEvidence: evidence.recordMetaEvidence,
        rawParticipantsText: this.valueText(this.cellValue(record, rawField)),
      };
    });
  }

  private unitReferenceNames(snapshot: LegacySnapshot): Map<string, string[]> {
    const table = this.requiredTable(snapshot, LEGACY_TABLE_NAMES.units);
    const primary = table.fields.find((field) => field.id === table.primaryFieldId);
    if (!primary) throw new Error(`LEGACY_REQUIRED_PRIMARY_FIELD_MISSING:${table.name}`);
    const names = new Map<string, string[]>();
    for (const record of table.records) {
      const name = normalizeEntityText(this.valueText(this.cellValue(record, primary))).normalized;
      if (!name) continue;
      const key = normalizeMatchText(name);
      names.set(key, [...(names.get(key) ?? []), name]);
    }
    return names;
  }

  private requiredTable(snapshot: LegacySnapshot, name: string): LegacyTableSnapshot {
    const table = snapshot.tables.find((candidate) => candidate.name === name);
    if (!table) throw new Error(`LEGACY_REQUIRED_TABLE_MISSING:${name}`);
    return table;
  }

  private requiredField(table: LegacyTableSnapshot, name: string): LegacyField {
    const fields = table.fields.filter((field) => field.name === name);
    if (fields.length !== 1) throw new Error(`LEGACY_REQUIRED_FIELD_INVALID:${table.name}.${name}`);
    return fields[0]!;
  }

  private recordEvidenceIndex(table: LegacyTableSnapshot): Map<string, LegacyRecordEvidence> {
    return new Map(table.records.map((record, index) => {
      const outer = this.object(table.recordMeta[record.id]);
      const meta = this.object(outer?.recMeta);
      return [record.id, {
        sourceRowPosition: index + 1,
        createdAt: this.metadataTime(meta?.createdTime),
        modifiedAt: this.metadataTime(meta?.modifiedTime),
        recordMetaEvidence: meta ? `recMeta keys=${Object.keys(meta).sort().join(", ")}` : "recordMeta.recMeta=ABSENT",
      }];
    }));
  }

  private batchOrderMetadata(value: unknown): { orderKey: number | null; explicit: boolean } {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      const object = this.object(item);
      if (!object) continue;
      for (const key of ["number", "sequence"]) {
        const candidate = object[key];
        const numeric = typeof candidate === "number" ? candidate : typeof candidate === "string" && candidate.trim() ? Number(candidate) : Number.NaN;
        if (Number.isFinite(numeric)) return { orderKey: numeric, explicit: true };
      }
    }
    return { orderKey: null, explicit: false };
  }

  private cellValue(record: LegacyRecord, field: LegacyField): unknown {
    const cell = record.cells[field.id];
    return cell && typeof cell === "object" && !Array.isArray(cell) ? (cell as LegacyCell).value : null;
  }

  private valueText(value: unknown): string {
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    const object = this.object(value);
    if (typeof object?.fullPhoneNum === "string" || typeof object?.fullPhoneNum === "number") {
      return String(object.fullPhoneNum).normalize("NFKC").trim();
    }
    return richText(value).normalize("NFKC").replace(/\r\n?/gu, "\n").trim();
  }

  private valueDisplay(value: unknown): string {
    const text = this.valueText(value);
    if (text) return text;
    if (Array.isArray(value)) return value.map((item) => this.valueDisplay(item)).filter(Boolean).join("; ");
    const object = this.object(value);
    if (!object) return "";
    return Object.entries(object).map(([key, item]) => `${key}=${this.valueDisplay(item) || String(item ?? "")}`).join(", ");
  }

  private metadataTime(value: unknown): string | null {
    if (typeof value === "number" || (typeof value === "string" && value.trim())) {
      const numeric = typeof value === "number" ? value : /^\d+(?:\.\d+)?$/u.test(value.trim()) ? Number(value) : Number.NaN;
      const date = Number.isFinite(numeric)
        ? new Date(Math.abs(numeric) < 100_000_000_000 ? numeric * 1_000 : numeric)
        : new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
    return value === null || value === undefined ? null : this.valueDisplay(value) || null;
  }

  private optionMap(field: LegacyField): Map<string, string> {
    const options = Array.isArray(field.property.options) ? field.property.options : [];
    return new Map(options.flatMap((value) => {
      const option = this.object(value);
      return typeof option?.id === "string" && typeof option.name === "string" ? [[option.id, option.name] as const] : [];
    }));
  }

  private apiErrorResponse(error: unknown): Record<string, unknown> | null {
    if (!error || typeof error !== "object" || !("getResponse" in error) || typeof error.getResponse !== "function") return null;
    return this.object(error.getResponse());
  }

  private object(value: unknown): Record<string, unknown> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  }
}

export function participantOrderReviewMarkdown(review: HumanReviewPackage): string {
  const lines = [
    "# Participant Order Human Review",
    "",
    `Source fingerprint: \`${review.sourceFingerprint}\``,
    `Order-review records: ${review.participantOrder.reviewRecordCount}`,
    `Standards: ${review.participantOrder.groups.length}`,
    "",
    "This report proposes evidence-backed order only. It does not apply any order or write any database.",
  ];
  for (const group of review.participantOrder.groups) {
    lines.push(
      "",
      `## ${escapeMarkdown(group.standardName)}`,
      "",
      `- Record count: ${group.recordCount}`,
      `- Legacy order evidence: ${group.sourceOrderReason}`,
      `- Helper list one-to-one: ${yesNo(group.helperListOneToOne)}`,
      `- Combined helper parsed participants: ${group.combinedHelperCoverage.parsedParticipantCount}`,
      `- Combined helper exact normalized set: ${yesNo(group.combinedHelperCoverage.exactNormalizedSet)}`,
      `- Missing participant: ${yesNo(group.missingParticipant)}`,
      `- Extra participant: ${yesNo(group.extraParticipant)}`,
      `- Duplicate participant: ${yesNo(group.duplicateParticipant)}`,
      `- Spelling/normalization difference: ${yesNo(group.spellingMismatch)}`,
      `- Normalized-name mismatch: ${yesNo(group.normalizedNameMismatch)}`,
      `- DETERMINISTIC_ORDER_RECOVERY_AVAILABLE = ${yesNo(group.deterministicOrderRecoveryAvailable)}`,
      `- Resolution: ${group.resolutionStatus}`,
    );
    lines.push(
      `- Combined missing: ${group.combinedHelperCoverage.missingParticipants.join("; ") || "NONE"}`,
      `- Combined extra: ${group.combinedHelperCoverage.extraParticipants.join("; ") || "NONE"}`,
      `- Combined duplicates: ${group.combinedHelperCoverage.duplicateParticipants.join("; ") || "NONE"}`,
    );
    if (group.helperReviews.length === 0) lines.push("", "No matching import-helper row was found for this standard.");
    for (const helper of group.helperReviews) {
      lines.push(
        "",
        `### Import Helper ${helper.sourceRecordId}`,
        "",
        `Business configuration Parser: ${helper.parserStatus}${helper.parserErrorCode ? ` (${helper.parserErrorCode})` : ""}`,
        "",
        "Raw participant list:",
        "",
        "```text",
        helper.rawParticipantsText.replaceAll("```", "` ` `"),
        "```",
        "",
        `Parsed order: ${helper.parsedParticipants.map((participant) => `${participant.order}. ${participant.name}`).join("; ") || "NONE"}`,
        `Set correspondence: ${helper.exactNormalizedSet ? "EXACT_NORMALIZED_100_PERCENT" : "NOT_EXACT"}`,
        `Missing: ${helper.missingParticipants.join("; ") || "NONE"}`,
        `Extra: ${helper.extraParticipants.join("; ") || "NONE"}`,
        `Duplicates: ${helper.duplicateParticipants.join("; ") || "NONE"}`,
      );
    }
    lines.push(
      "",
      "| Proposed order | 参编单位 | Legacy participation evidence | Import-helper order | Unit reference | Status | Difference reason |",
      "| ---: | --- | --- | ---: | --- | --- | --- |",
    );
    for (const row of group.rows) {
      lines.push(`| ${row.proposedOrder ?? "-"} | ${escapeTable(row.participantUnit)} | source order=${escapeTable(row.legacyOrder ?? "blank")}; batch=${escapeTable(row.importBatch ?? "blank")} | ${row.importHelperOrder ?? "-"} | ${escapeTable(row.unitReferenceName ?? row.unitReferenceStatus)} | ${row.status} | ${escapeTable(row.differenceReason)} |`);
    }
  }
  return lines.join("\n");
}

export function participantOrderFinalReviewMarkdown(review: HumanReviewPackage): string {
  const lines = [
    "# Legacy migrationA.2 Participant Order Final Review",
    "",
    `Source SHA256: \`${review.sourceFingerprint}\``,
    "",
    "This report preserves the human-readable order evidence. The Legacy source is unchanged; any applied order exists only in the ignored private resolution and disposable preview/dry-run.",
    "",
    "DETERMINISTIC_FULL_ORDER_AVAILABLE: NO",
    `MIGRATION_RESOLUTION_APPLIED: ${yesNo(review.resolutionApplied)}`,
  ];
  for (const group of review.participantOrder.groups) {
    lines.push("", `## ${escapeMarkdown(group.standardName)}`, "");
    if (group.recordCount === 1 && group.helperReviews.length === 0 && group.manualProposal.available) {
      lines.push(
        "### Legacy participation records",
        "",
        "| Current row | Record ID (short) | 参编单位 raw | 参编单位 normalized | Legacy order/index evidence | Helper evidence |",
        "| ---: | --- | --- | --- | --- | --- |",
      );
      for (const [index, row] of group.rows.entries()) lines.push(`| ${index + 1} | ${shortId(row.sourceRecordId)} | ${escapeTable(row.participantUnitRaw)} | ${escapeTable(row.participantUnit)} | order=${escapeTable(row.legacyOrder ?? "blank")}; source row=${row.legacyRowPosition}; createdAt=${escapeTable(row.legacyCreatedAt ?? "ABSENT")}; modifiedAt=${escapeTable(row.legacyModifiedAt ?? "ABSENT")} | ${helperEvidenceText(row.helperEvidence)} |`);
      lines.push(
        "",
        "### Why deterministic recovery is NO",
        "",
        "This standard has one current participation row, but no matching import-helper row and no helper occurrence for the unit. A one-row source table does not prove that the historical standard had no additional participants; the current row position is only source-layout evidence, not a business order decision.",
        "",
        `Evidence of other participant units: ${group.helperMetadataAnalysis.coveredParticipantNames.length > 0 || group.extraParticipant ? "FOUND" : "NONE_FOUND in the audited participation table, matching helper rows, unit reference occurrences, and reviewed row fields"}.`,
        "",
        "PROPOSED_MANUAL_ORDER:",
        `1. ${escapeMarkdown(group.manualProposal.unit ?? group.rows[0]?.participantUnit ?? "")}`,
        "",
        `Proposal evidence: ${group.manualProposal.reason}`,
        `Risk: ${group.manualProposal.risk}`,
        "",
        review.resolutionApplied ? "The canonical migrated-set order is applied only by the ignored private resolution." : "This proposal is not applied.",
      );
      continue;
    }
    if (review.resolutionApplied) {
      lines.push(
        "",
        "G. Final result:",
        "",
        "DETERMINISTIC_FULL_ORDER_AVAILABLE: NO",
        "MIGRATION_RESOLUTION_STATUS: APPLIED",
        "",
        "| Target order | 参编单位 | Order source |",
        "| ---: | --- | --- |",
        ...[...group.rows].sort((left, right) => (left.resolvedOrder ?? Number.POSITIVE_INFINITY) - (right.resolvedOrder ?? Number.POSITIVE_INFINITY)).map((row) => `| ${row.resolvedOrder ?? "-"} | ${escapeTable(row.participantUnit)} | ${row.resolvedOrderSource ?? "UNRESOLVED"} |`),
      );
      continue;
    }
    lines.push(
      `### Current ${group.recordCount} participation records`,
      "",
      "| Current row | 参编单位 | Legacy order evidence | Helper batch | Position in helper | Status |",
      "| ---: | --- | --- | --- | ---: | --- |",
    );
    for (const [index, row] of group.rows.entries()) {
      const helperBatch = row.helperEvidence.map((item) => `${shortId(item.helperRecordId)} / ${item.helperBatch}`).join("; ") || "NOT_COVERED";
      const helperPosition = row.helperEvidence.map((item) => item.position ?? "-").join(", ") || "-";
      const status = row.helperEvidence.length > 0 ? "COVERED_BY_HELPER" : "NOT_COVERED_BY_HELPER";
      lines.push(`| ${index + 1} | ${escapeTable(row.participantUnit)} | order=${escapeTable(row.legacyOrder ?? "blank")}; source row=${row.legacyRowPosition}; createdAt=${escapeTable(row.legacyCreatedAt ?? "ABSENT")}; modifiedAt=${escapeTable(row.legacyModifiedAt ?? "ABSENT")} | ${escapeTable(helperBatch)} | ${helperPosition} | ${status} |`);
    }
    for (const [index, helper] of group.helperReviews.entries()) {
      lines.push(
        "",
        `### Helper Batch ${index + 1} (${shortId(helper.sourceRecordId)})`,
        "",
        `Batch label/evidence: ${escapeMarkdown(helper.helperBatch)}`,
        `Batch order key: ${helper.helperBatchOrderKey ?? "ABSENT"}; explicit order metadata: ${yesNo(helper.explicitBatchOrderMetadata)}`,
        `Helper source row position: ${helper.sourceRowPosition}`,
        `createdAt: ${helper.createdAt ?? "ABSENT"}; modifiedAt: ${helper.modifiedAt ?? "ABSENT"}`,
        `Record metadata: ${escapeMarkdown(helper.recordMetaEvidence)}`,
        "",
        "原始文本：",
        "",
        "```text",
        helper.rawParticipantsText.replaceAll("```", "` ` `"),
        "```",
        "",
        "Parser result:",
        "",
        ...(helper.parsedParticipants.length > 0 ? helper.parsedParticipants.map((participant) => `${participant.order}. ${escapeMarkdown(participant.name)}`) : [helper.parserErrorCode ?? "PARSER_ERROR"]),
      );
    }
    const analysis = group.helperMetadataAnalysis;
    lines.push(
      "",
      "### Helper batch reconciliation",
      "",
      `A. ${analysis.coveredParticipantNames.length} 个被 helper 覆盖的单位：${analysis.coveredParticipantNames.map(escapeMarkdown).join("、") || "NONE"}`,
      `B. ${analysis.uncoveredParticipantNames.length === 1 ? `唯一没有被 helper 覆盖的第 ${group.recordCount} 个单位` : "未被 helper 覆盖的单位"}：${analysis.uncoveredParticipantNames.map(escapeMarkdown).join("、") || "NONE"}`,
      `C. overlap: ${yesNo(analysis.overlap)}; duplicate: ${yesNo(analysis.duplicate)}; shared participant: ${yesNo(analysis.sharedParticipant)}; explicit batch order metadata: ${yesNo(analysis.explicitBatchOrderMetadata)}; createdAt/order metadata: ${yesNo(analysis.createdAtOrderMetadata)}; source row position metadata: ${yesNo(analysis.sourceRowPositionMetadata)}`,
      `D. Three-batch total order determinable: ${yesNo(analysis.batchOrderDeterminable)}`,
      "",
      "E. Known partial order (within each helper only):",
      ...(analysis.knownPartialOrders.length > 0 ? analysis.knownPartialOrders.map((order) => `- ${escapeMarkdown(order)}`) : ["- NONE"]),
      "",
      "F. Evidence for the uncovered 14th unit:",
    );
    const uncoveredRows = group.rows.filter((row) => analysis.uncoveredParticipantNames.some((name) => normalizeMatchText(name) === normalizeMatchText(row.participantUnit)));
    for (const row of uncoveredRows) {
      const currentIndex = group.rows.findIndex((candidate) => candidate.sourceRecordId === row.sourceRecordId);
      const previous = currentIndex > 0 ? group.rows[currentIndex - 1]?.participantUnit : null;
      const next = currentIndex >= 0 && currentIndex + 1 < group.rows.length ? group.rows[currentIndex + 1]?.participantUnit : null;
      lines.push(
        `- Unit: ${escapeMarkdown(row.participantUnit)}`,
        `- current row position: ${row.legacyRowPosition}; current legacy order: ${escapeMarkdown(row.legacyOrder ?? "blank")}`,
        `- createdAt: ${row.legacyCreatedAt ?? "ABSENT"}; source index evidence: ${row.legacyRowPosition}`,
        `- neighboring rows: previous=${escapeMarkdown(previous ?? "NONE")}; next=${escapeMarkdown(next ?? "NONE")}`,
        `- other fields: participant batch=${escapeMarkdown(row.importBatch ?? "blank")}; unit reference=${row.unitReferenceStatus}; helper occurrence=${helperEvidenceText(row.helperEvidence)}`,
        `- notes: ${escapeMarkdown(row.notes || "blank")}; matched contract count: ${row.matchedContractCount}`,
        `- no business order evidence beyond source layout: ${yesNo(row.legacyOrder === null || row.legacyOrder === undefined || row.helperEvidence.length === 0)}`,
      );
    }
    lines.push(
      "",
      "G. Final result:",
      "",
      "DETERMINISTIC_FULL_ORDER_AVAILABLE: NO",
      "",
      "MANUAL_ORDER_REQUIRED",
      "",
      "请用户只填写以下顺序：",
      "",
      ...Array.from({ length: group.recordCount }, (_, index) => `${index + 1}. ______`),
      "",
      `全部 ${group.recordCount} 个单位名称供选择：`,
      "",
      ...group.rows.map((row) => `- ${escapeMarkdown(row.participantUnit)}`),
      "",
      "跨 helper 批次的顺序仍未应用。",
    );
  }
  return lines.join("\n");
}

export function relationReadinessMarkdown(review: HumanReviewPackage): string {
  const relation = review.relationReadiness;
  const lines = [
    "# Relation Readiness Explanation",
    "",
    `0 contract: ${relation.zeroContract}`,
    `1 contract: ${relation.oneContract}`,
    `2+ contracts: ${relation.multipleContracts}`,
    `READY relation edges: ${relation.readyRelationEdges}`,
    `One-contract rows WITHHELD: ${relation.oneContractRowsWithheld}/${relation.oneContract}`,
    `All one-contract rows withheld by participant review: ${yesNo(relation.allOneContractRowsWithheld)}`,
    `Blocking: ${relation.blockingIssues.join(", ") || "NONE"}`,
    "",
    review.resolutionApplied
      ? `Private resolution applied: ${relation.readyRelationEdges} exact relation edge(s) are ready and no resolved one-contract row remains withheld.`
      : relation.allOneContractRowsWithheld
      ? `All ${relation.oneContract} exact one-contract candidate(s) produce zero READY relation edges because every such participation row is WITHHELD by order review. Dry-run writes only READY rows, so no relation edge can be created for them.`
      : "MIGRATION_VERIFICATION_INCONSISTENCY: at least one exact one-contract row is READY, so zero READY relation edges cannot be reconciled.",
    "",
    "| Record ID | 标准名称 | 参编单位 | Order status | Readiness | Matched contracts |",
    "| --- | --- | --- | --- | --- | ---: |",
  ];
  for (const row of relation.rows) lines.push(`| ${row.sourceRecordId} | ${escapeTable(row.standardName)} | ${escapeTable(row.participantUnit)} | ${row.orderStatus} | ${row.readiness} | ${row.matchedContractCount} |`);
  return lines.join("\n");
}

export function classificationReviewMarkdown(review: HumanReviewPackage): string {
  const classification = review.classification;
  const lines = [
    "# Formal / Test Classification Review",
    "",
    "## Frozen Rules",
    "",
    "- TEST: unit or standard identity contains an explicit frozen marker (`测试`, `示例`, Latin whole-word `test` or `demo`).",
    "- FORMAL: the record has complete positive provenance evidence: Source-of-Truth contract row, unique resolved unit and standard references, valid signed date and contract amount, valid-or-blank paid amount, and exactly one source reference from each Legacy mirror.",
    "- UNKNOWN: identity is incomplete or any required positive provenance evidence is missing and no explicit TEST marker applies.",
    "- Absence of a TEST marker is never sufficient evidence for FORMAL.",
    "",
    `Formal: ${classification.formal}`,
    `Test: ${classification.test}`,
    `Unknown: ${classification.unknown}`,
    "",
    `Tracked historical comparison: ${classification.historicalComparison}`,
    classification.historicalComparisonReason,
    "",
    "| Legacy record ID | 客户单位 | 标准名称 | Classification | Evidence / Reason |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const row of classification.rows) {
    lines.push(`| ${row.sourceRecordId} | ${escapeTable(row.customerUnit)} | ${escapeTable(row.standardName)} | ${row.classification} | ${escapeTable(`${row.evidence.join(", ") || "NONE"}; ${row.reason}`)} |`);
  }
  return lines.join("\n");
}

export function contactFieldsReviewMarkdown(review: HumanReviewPackage): string {
  const lines = [
    "# Contact Fields Review",
    "",
    review.resolutionApplied
      ? "The user-approved KEEP_AS_CONTRACT_FIELDS decision is applied by the Legacy migrationA.3 Target metadata revision; values remain contract-level."
      : "This analysis uses only the Legacy contract-row distribution and awaits a private bound resolution.",
  ];
  for (const field of review.contacts) {
    lines.push(
      "",
      `## ${field.fieldName}`,
      "",
      `- Nonblank: ${field.nonblankCount}`,
      `- Distinct normalized values: ${field.distinctCount}`,
      `- Customer units with multiple distinct values: ${field.customerUnitsWithMultipleValues.length}`,
      `- Distribution assessment: ${field.distributionAssessment}`,
      `- Evidence: ${field.evidence}`,
    );
    if (field.customerUnitsWithMultipleValues.length > 0) {
      lines.push("", "| 客户单位 | Distinct values across contracts |", "| --- | ---: |");
      for (const customer of field.customerUnitsWithMultipleValues) lines.push(`| ${escapeTable(customer.customerUnit)} | ${customer.distinctValueCount} |`);
    }
  }
  lines.push(
    "",
    "## OPTION A - KEEP_AS_CONTRACT_FIELDS",
    "",
    "Add `合同联系人` (text), `电话` (text), and `邮箱` (text) as metadata fields on the existing Business configuration `客户合同信息表`. This retains per-contract values, including repetitions. It keeps exactly two business physical metadata Tables, adds no SQL business model or mirror Table, and leaves Generic Core unchanged. This review does not apply the manifest change.",
    "",
    "## OPTION B - DROP_FROM_MIGRATION",
    "",
    "Keep the Business configuration Target Schema unchanged and explicitly exclude the three Legacy fields from migration. This loses their values but creates no schema change and no duplicate customer representation. It must be a recorded human decision, not an automatic drop.",
    "",
    "Resolved decision: KEEP_AS_CONTRACT_FIELDS. No `客户管理` physical mirror Table is required or permitted.",
  );
  return lines.join("\n");
}

export function humanDecisionSummaryMarkdown(review: HumanReviewPackage): string {
  const lines = [
    "# Legacy migration Human Decisions Required",
    "",
    `Source SHA256: \`${review.sourceFingerprint}\``,
    "",
    "All Legacy migrationA.3 human decisions are recorded for migration preparation. The Legacy source and formal Target database remain unchanged.",
  ];
  lines.push(
    "",
    "## Confirmed Decisions",
    "",
    "Contact fields:",
    "DECIDED = KEEP_AS_CONTRACT_FIELDS",
    "",
    "The Legacy migrationA.3 Target metadata revision adds these fields to the existing `客户合同信息表`:",
    "- 合同联系人: text",
    "- 电话: text",
    "- 邮箱: text",
    "",
    "No customer-level physical Table or mirror Table is created by this decision.",
    "",
    "Formal/Test:",
    "DECIDED = APPROVE_EVIDENCE_BASED_CLASSIFICATION",
    `Accepted classification: Formal=${review.classification.formal}, Test=${review.classification.test}, Unknown=${review.classification.unknown}.`,
    "",
    "## Participant Order",
    "",
    `Participant order: ${review.resolutionApplied ? "RESOLVED" : "PENDING"}`,
    `Reviewed standards: ${review.participantOrder.groups.map((group) => `${group.standardName} (${group.recordCount} rows)`).join("; ") || "NONE"}`,
    "",
    review.resolutionApplied ? "The ignored private resolution binds every reviewed participant row to an explicit order and evidence source." : "Participant Order remains unresolved. The confirmed Contact fields and Formal/Test decisions are excluded from the unresolved human-decision count.",
    `Unresolved human decision count: ${review.readiness.unresolvedHumanDecisionTopics}`,
    "",
    "Formal Migration Commit: NOT_STARTED",
  );
  if (review.relationExpectation) {
    const relation = review.relationExpectation;
    lines.push(
      "",
      "## Relation Expectation",
      "",
      relation.status,
      `Old provisional 0/1/2+/edges: ${relation.provisional.participantsWithNoContract}/${relation.provisional.participantsWithOneContract}/${relation.provisional.participantsWithMultipleContracts}/${relation.provisional.activeRelationEdges}`,
      `Approved normalized 0/1/2+/edges: ${relation.approved.participantsWithNoContract}/${relation.approved.participantsWithOneContract}/${relation.approved.participantsWithMultipleContracts}/${relation.approved.activeRelationEdges}`,
      `Normalization-derived new exact matches: ${relation.normalizationDerivedNewExactMatches}`,
    );
  }
  return lines.join("\n");
}

function yesNo(value: boolean): "YES" | "NO" { return value ? "YES" : "NO"; }
function shortId(value: string): string { return value.length <= 12 ? value : `${value.slice(0, 6)}...${value.slice(-4)}`; }
function helperEvidenceText(value: Array<{ helperRecordId: string; helperBatch: string; helperRowPosition: number; position: number | null }>): string {
  return value.length === 0 ? "NONE" : value.map((item) => `${shortId(item.helperRecordId)} / batch=${item.helperBatch} / helper row=${item.helperRowPosition} / position=${item.position ?? "-"}`).join("; ");
}
function escapeMarkdown(value: unknown): string { return String(value ?? "").replace(/[\r\n]+/gu, " "); }
function escapeTable(value: unknown): string { return escapeMarkdown(value).replaceAll("|", "\\|"); }
