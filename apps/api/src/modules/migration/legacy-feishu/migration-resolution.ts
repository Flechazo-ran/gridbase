import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { auditLegacyFields } from "./legacy-field-audit";
import { HumanReviewBuilder } from "./human-review";
import { normalizedMatchKey } from "./legacy-normalizer";
import {
  LEGACY_MIGRATION_MAPPING_VERSION,
  TARGET_SCHEMA_FINGERPRINT,
  migrationRunId,
} from "./migration.constants";
import type {
  LegacySnapshot,
  MigrationIssue,
  MigrationPreview,
  MigrationResolutionDecision,
  MigrationResolutionFile,
  ParticipantOrderSource,
} from "./migration.types";

interface ResolutionCatalogItem {
  manualReviewItemId: string;
  decision: MigrationResolutionDecision["decision"];
  sourceFieldId?: string;
  sourceRecordId?: string;
  targetField?: "合同联系人" | "电话" | "邮箱";
  expectedOrderSource?: ParticipantOrderSource;
}

const contactTargetFields = new Set(["合同联系人", "电话", "邮箱"] as const);

export function migrationReviewItemId(issue: Pick<MigrationIssue, "entityType" | "sourceTableId" | "sourceRecordId" | "code" | "details">): string {
  return createHash("sha256")
    .update([issue.entityType, issue.sourceTableId ?? "", issue.sourceRecordId ?? "", String(issue.details?.fieldId ?? ""), issue.code].join("\u0000"))
    .digest("hex");
}

export function migrationResolutionFingerprint(resolution: MigrationResolutionFile): string {
  return createHash("sha256").update(JSON.stringify(canonical(resolution))).digest("hex");
}

export class MigrationResolutionService {
  async read(path: string): Promise<MigrationResolutionFile> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      throw this.invalid("Resolution 文件无法读取或不是合法 JSON", { cause: error instanceof Error ? error.message : String(error) });
    }
    return parsed as MigrationResolutionFile;
  }

  apply(snapshot: LegacySnapshot, preview: MigrationPreview, resolution: MigrationResolutionFile): MigrationPreview {
    const catalog = this.catalog(snapshot, preview);
    const differences = this.validateEnvelope(snapshot, resolution);
    this.validateExpectedOutcome(preview, resolution, differences);
    const decisions = Array.isArray(resolution.decisions) ? resolution.decisions : [];
    const byId = new Map<string, MigrationResolutionDecision>();
    for (const decision of decisions) {
      if (!this.isDecision(decision)) {
        differences.push("存在未知或结构无效的 decision");
        continue;
      }
      if (byId.has(decision.manualReviewItemId)) differences.push(`decision 重复：${decision.manualReviewItemId}`);
      byId.set(decision.manualReviewItemId, decision);
    }
    const catalogById = new Map(catalog.map((item) => [item.manualReviewItemId, item]));
    for (const id of byId.keys()) if (!catalogById.has(id)) differences.push(`引用不存在的 manualReviewItemId：${id}`);
    for (const item of catalog) {
      const decision = byId.get(item.manualReviewItemId);
      if (!decision) {
        differences.push(`遗漏 decision：${item.manualReviewItemId}`);
        continue;
      }
      this.validateDecision(item, decision, preview, differences);
    }
    if (decisions.length !== catalog.length) differences.push(`decision 数量不完整：expected ${catalog.length}, actual ${decisions.length}`);

    const orderDecisions = decisions.filter((decision): decision is Extract<MigrationResolutionDecision, { decision: "SET_PARTICIPANT_ORDER" }> => decision.decision === "SET_PARTICIPANT_ORDER");
    this.validateParticipantOrders(snapshot, preview, orderDecisions, differences);
    if (differences.length > 0) throw this.invalid("Resolution 校验失败", { differences });

    const resolved = structuredClone(preview);
    const orderBySource = new Map(orderDecisions.map((decision) => [decision.sourceRecordId, decision]));
    for (const row of resolved.participants) {
      const decision = orderBySource.get(row.sourceRecordId);
      if (!decision) continue;
      row.target.participantOrder = decision.order;
      row.issues = row.issues.map((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED"
        ? this.resolvedOrderIssue(issue, decision)
        : issue);
      row.status = row.classification === "TEST"
        ? "EXCLUDED"
        : row.issues.some((issue) => issue.severity === "REVIEW" || issue.severity === "ERROR") ? "REVIEW" : "READY";
    }
    resolved.issues = resolved.issues.map((issue) => {
      if (issue.code !== "PARTICIPANT_ORDER_REVIEW_REQUIRED" || !issue.sourceRecordId) return issue;
      const decision = orderBySource.get(issue.sourceRecordId);
      return decision ? this.resolvedOrderIssue(issue, decision) : issue;
    });
    const reviewIssues = resolved.issues.filter((issue) => issue.severity === "REVIEW" || issue.severity === "ERROR");
    const fingerprint = migrationResolutionFingerprint(resolution);
    resolved.resolutionFingerprint = fingerprint;
    resolved.decisionVersion = resolution.decisionVersion;
    resolved.resolutionApplied = true;
    resolved.migrationRunId = migrationRunId(snapshot.fingerprint.sha256, fingerprint);
    resolved.status = reviewIssues.length === 0 ? "PREVIEW_READY" : "PREVIEW_READY_WITH_MANUAL_REVIEW";
    resolved.counts = {
      ...resolved.counts,
      contractsReady: resolved.contracts.filter((row) => row.status === "READY").length,
      contractsReview: resolved.contracts.filter((row) => row.status === "REVIEW").length,
      contractsExcluded: resolved.contracts.filter((row) => row.status === "EXCLUDED").length,
      participantsReady: resolved.participants.filter((row) => row.status === "READY").length,
      participantsReview: resolved.participants.filter((row) => row.status === "REVIEW").length,
      participantsExcluded: resolved.participants.filter((row) => row.status === "EXCLUDED").length,
      manualReviewItems: reviewIssues.length,
    };
    if (resolved.counts.contractsReady !== resolution.expectedCounts.readyContracts) differences.push(`READY contract 数量变化：expected ${resolution.expectedCounts.readyContracts}, actual ${resolved.counts.contractsReady}`);
    if (resolved.counts.participantsReady !== resolution.expectedCounts.readyParticipants) differences.push(`READY participant 数量变化：expected ${resolution.expectedCounts.readyParticipants}, actual ${resolved.counts.participantsReady}`);
    if (differences.length > 0) throw this.invalid("Resolution 应用结果与批准预期不一致", { differences });
    resolved.expectedCounts = structuredClone(resolution.expectedCounts);
    resolved.relationExpectation = structuredClone(resolution.relationExpectation);
    return resolved;
  }

  catalog(snapshot: LegacySnapshot, preview: MigrationPreview): ResolutionCatalogItem[] {
    const fieldItems = auditLegacyFields(snapshot)
      .filter((field): field is typeof field & { targetField: "合同联系人" | "电话" | "邮箱" } => contactTargetFields.has(field.targetField as "合同联系人" | "电话" | "邮箱"))
      .map((field): ResolutionCatalogItem => ({
        manualReviewItemId: migrationReviewItemId({
          entityType: "FIELD",
          sourceTableId: field.sourceTableId,
          code: "CONTACT_FIELD_DECISION_REQUIRED",
          details: { fieldId: field.sourceFieldId },
        }),
        decision: "KEEP_AS_CONTRACT_FIELD",
        sourceFieldId: field.sourceFieldId,
        targetField: field.targetField,
      }));
    const classificationItem: ResolutionCatalogItem = {
      manualReviewItemId: migrationReviewItemId({ entityType: "SOURCE", code: "FORMAL_TEST_CLASSIFICATION_DECISION" }),
      decision: "APPROVE_EVIDENCE_BASED_CLASSIFICATION",
    };
    const humanReview = new HumanReviewBuilder().build(snapshot, preview);
    const rowEvidence = new Map(humanReview.participantOrder.groups.flatMap((group) => group.rows.map((row) => {
      const expectedOrderSource: ParticipantOrderSource = group.recordCount === 1 && group.helperReviews.length === 0
        ? "SINGLE_MIGRATED_RECORD_CANONICAL_ORDER"
        : row.helperEvidence.length > 0 ? "LEGACY_HELPER_DETERMINISTIC" : "HUMAN_APPROVED_APPEND";
      return [row.sourceRecordId, expectedOrderSource] as const;
    })));
    const orderItems = preview.issues
      .filter((issue) => issue.code === "PARTICIPANT_ORDER_REVIEW_REQUIRED" && Boolean(issue.sourceRecordId))
      .map((issue): ResolutionCatalogItem => ({
        manualReviewItemId: migrationReviewItemId(issue),
        decision: "SET_PARTICIPANT_ORDER",
        sourceRecordId: issue.sourceRecordId!,
        expectedOrderSource: rowEvidence.get(issue.sourceRecordId!)!,
      }));
    return [...fieldItems, classificationItem, ...orderItems];
  }

  private validateEnvelope(snapshot: LegacySnapshot, resolution: MigrationResolutionFile): string[] {
    const differences: string[] = [];
    if (!resolution || typeof resolution !== "object") return ["Resolution 根对象无效"];
    if (resolution.sourceFingerprint !== snapshot.fingerprint.sha256) differences.push("source fingerprint mismatch");
    if (resolution.mappingVersion !== LEGACY_MIGRATION_MAPPING_VERSION) differences.push("mapping version mismatch");
    if (resolution.targetSchemaFingerprint !== TARGET_SCHEMA_FINGERPRINT) differences.push("target schema fingerprint mismatch");
    if (typeof resolution.decisionVersion !== "string" || !resolution.decisionVersion.trim()) differences.push("decisionVersion 缺失");
    if (!this.validTimestamp(resolution.generatedAt) || !this.validTimestamp(resolution.approvedAt)) differences.push("generatedAt/approvedAt 无效");
    if (!Array.isArray(resolution.decisions)) differences.push("decisions 必须为数组");
    if (!resolution.expectedCounts || typeof resolution.expectedCounts !== "object") differences.push("expectedCounts 缺失");
    if (!resolution.relationExpectation || typeof resolution.relationExpectation !== "object") differences.push("relationExpectation 缺失");
    return differences;
  }

  private validateExpectedOutcome(preview: MigrationPreview, resolution: MigrationResolutionFile, differences: string[]): void {
    const expected = resolution.expectedCounts;
    const revision = resolution.relationExpectation;
    if (!expected || !revision) return;
    const actual = {
      formalContracts: preview.contracts.filter((row) => row.classification === "FORMAL").length,
      testContracts: preview.contracts.filter((row) => row.classification === "TEST").length,
      unknownContracts: preview.contracts.filter((row) => row.classification === "UNKNOWN").length,
      participantsWithNoContract: preview.participants.filter((row) => row.matchedContractSourceRecordIds.length === 0).length,
      participantsWithOneContract: preview.participants.filter((row) => row.matchedContractSourceRecordIds.length === 1).length,
      participantsWithMultipleContracts: preview.participants.filter((row) => row.matchedContractSourceRecordIds.length > 1).length,
      activeRelationEdges: preview.participants.reduce((sum, row) => sum + row.matchedContractSourceRecordIds.length, 0),
      contractContactNonblank: preview.contracts.filter((row) => row.target.contractContact !== null).length,
      phoneNonblank: preview.contracts.filter((row) => row.target.phone !== null).length,
      emailNonblank: preview.contracts.filter((row) => row.target.email !== null).length,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (!this.nonNegativeInteger(value)) differences.push(`expectedCounts.${key} 无效`);
    }
    for (const key of ["formalContracts", "testContracts", "unknownContracts", "participantsWithNoContract", "participantsWithOneContract", "participantsWithMultipleContracts", "activeRelationEdges", "contractContactNonblank", "phoneNonblank", "emailNonblank"] as const) {
      if (expected[key] !== actual[key]) differences.push(`${key} 变化：expected ${expected[key]}, actual ${actual[key]}`);
    }
    if (revision.status !== "RELATION_EXPECTATION_REVISED" || !revision.reason?.trim()) differences.push("relationExpectation revision metadata 无效");
    for (const group of [revision.provisional, revision.approved]) {
      if (!group || Object.values(group).some((value) => !this.nonNegativeInteger(value))) differences.push("relationExpectation counts 无效");
    }
    if (revision.approved && (
      revision.approved.participantsWithNoContract !== expected.participantsWithNoContract
      || revision.approved.participantsWithOneContract !== expected.participantsWithOneContract
      || revision.approved.participantsWithMultipleContracts !== expected.participantsWithMultipleContracts
      || revision.approved.activeRelationEdges !== expected.activeRelationEdges
    )) differences.push("relationExpectation.approved 与 expectedCounts 不一致");
    const sourceIds = revision.normalizationDerivedParticipantSourceRecordIds;
    if (!Array.isArray(sourceIds) || new Set(sourceIds).size !== sourceIds.length || sourceIds.length !== revision.normalizationDerivedNewExactMatches) {
      differences.push("normalization-derived match source IDs 不完整或重复");
      return;
    }
    const participantBySource = new Map(preview.participants.map((row) => [row.sourceRecordId, row]));
    const contractsBySource = new Map(preview.contracts.map((row) => [row.sourceRecordId, row]));
    for (const sourceId of sourceIds) {
      const participant = participantBySource.get(sourceId);
      if (!participant || participant.raw.participantUnit === participant.target.participantUnit || participant.matchedContractSourceRecordIds.length === 0) {
        differences.push(`normalization-derived participant evidence 无效：${sourceId}`);
        continue;
      }
      const exact = participant.matchedContractSourceRecordIds.every((contractId) => {
        const contract = contractsBySource.get(contractId);
        return contract
          && normalizedMatchKey(contract.target.customerUnit) === normalizedMatchKey(participant.target.participantUnit)
          && normalizedMatchKey(contract.target.standardName) === normalizedMatchKey(participant.target.standardName);
      });
      if (!exact) differences.push(`normalization-derived relation 不是 exact match：${sourceId}`);
    }
  }

  private validateDecision(item: ResolutionCatalogItem, decision: MigrationResolutionDecision, preview: MigrationPreview, differences: string[]): void {
    if (decision.decision !== item.decision) {
      differences.push(`decision action 不匹配：${item.manualReviewItemId}`);
      return;
    }
    if (!decision.evidence.trim()) differences.push(`decision evidence 为空：${item.manualReviewItemId}`);
    if (decision.decision === "KEEP_AS_CONTRACT_FIELD") {
      if (decision.sourceFieldId !== item.sourceFieldId || decision.targetField !== item.targetField) differences.push(`字段 decision 不匹配：${item.manualReviewItemId}`);
    } else if (decision.decision === "APPROVE_EVIDENCE_BASED_CLASSIFICATION") {
      const actual = {
        formal: preview.contracts.filter((row) => row.classification === "FORMAL").length,
        test: preview.contracts.filter((row) => row.classification === "TEST").length,
        unknown: preview.contracts.filter((row) => row.classification === "UNKNOWN").length,
      };
      if (decision.expectedFormal !== actual.formal || decision.expectedTest !== actual.test || decision.expectedUnknown !== actual.unknown) {
        differences.push(`Formal/Test classification 数量变化：expected ${decision.expectedFormal}/${decision.expectedTest}/${decision.expectedUnknown}, actual ${actual.formal}/${actual.test}/${actual.unknown}`);
      }
    } else {
      if (decision.sourceRecordId !== item.sourceRecordId) differences.push(`participant sourceRecordId 不匹配：${item.manualReviewItemId}`);
      if (decision.orderSource !== item.expectedOrderSource) differences.push(`participant orderSource 不匹配：${item.manualReviewItemId}`);
    }
  }

  private validateParticipantOrders(snapshot: LegacySnapshot, preview: MigrationPreview, decisions: Array<Extract<MigrationResolutionDecision, { decision: "SET_PARTICIPANT_ORDER" }>>, differences: string[]): void {
    const decisionBySource = new Map<string, number>();
    for (const decision of decisions) {
      if (!Number.isInteger(decision.order) || decision.order <= 0) differences.push(`participant order 无效：${decision.sourceRecordId}`);
      if (decisionBySource.has(decision.sourceRecordId)) differences.push(`participant decision 重复：${decision.sourceRecordId}`);
      decisionBySource.set(decision.sourceRecordId, decision.order);
    }
    const activeSourceIds = new Set(preview.participants.filter((row) => row.status !== "EXCLUDED").map((row) => row.sourceRecordId));
    for (const sourceId of decisionBySource.keys()) if (!activeSourceIds.has(sourceId)) differences.push(`participant record 不存在：${sourceId}`);
    const groups = new Map<string, number[]>();
    for (const row of preview.participants.filter((candidate) => candidate.status !== "EXCLUDED")) {
      const order = decisionBySource.get(row.sourceRecordId) ?? row.target.participantOrder;
      groups.set(row.target.standardName, [...(groups.get(row.target.standardName) ?? []), order ?? Number.NaN]);
    }
    for (const [standardName, orders] of groups) {
      const sorted = [...orders].sort((left, right) => left - right);
      if (sorted.some((order, index) => order !== index + 1)) differences.push(`参编顺序不是完整 1..N：${standardName}`);
    }
    const review = new HumanReviewBuilder().build(snapshot, preview);
    for (const group of review.participantOrder.groups) {
      if (group.recordCount === 1 && group.helperReviews.length === 0) {
        const row = group.rows[0];
        if (row && decisionBySource.get(row.sourceRecordId) !== 1) differences.push(`单条 migrated set canonical order 必须为 1：${row.sourceRecordId}`);
        continue;
      }
      if (!group.helperMetadataAnalysis.batchOrderDeterminable) continue;
      let expectedOrder = 1;
      for (const helper of [...group.helperReviews].sort((left, right) => left.helperBatchOrderKey! - right.helperBatchOrderKey!)) {
        for (const parsed of helper.parsedParticipants) {
          const row = group.rows.find((candidate) => candidate.helperEvidence.some((evidence) => evidence.helperRecordId === helper.sourceRecordId && evidence.position === parsed.order));
          if (!row || decisionBySource.get(row.sourceRecordId) !== expectedOrder) differences.push(`helper deterministic partial order 被改变：${helper.sourceRecordId}:${parsed.order}`);
          expectedOrder += 1;
        }
      }
    }
  }

  private resolvedOrderIssue(issue: MigrationIssue, decision: Extract<MigrationResolutionDecision, { decision: "SET_PARTICIPANT_ORDER" }>): MigrationIssue {
    return {
      ...issue,
      severity: "WARNING",
      message: "参编顺序已由绑定的私有 Migration Resolution 解决",
      details: { ...(issue.details ?? {}), resolvedOrder: decision.order, orderSource: decision.orderSource, resolutionApplied: true },
    };
  }

  private isDecision(value: unknown): value is MigrationResolutionDecision {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const decision = value as Record<string, unknown>;
    return typeof decision.manualReviewItemId === "string"
      && typeof decision.evidence === "string"
      && ["KEEP_AS_CONTRACT_FIELD", "APPROVE_EVIDENCE_BASED_CLASSIFICATION", "SET_PARTICIPANT_ORDER"].includes(String(decision.decision));
  }

  private validTimestamp(value: unknown): boolean {
    return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));
  }

  private nonNegativeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }

  private invalid(message: string, details: Record<string, unknown>): Error {
    return new Error(`MIGRATION_RESOLUTION_INVALID:${message}:${JSON.stringify(details)}`);
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => canonical(entry));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => [key, canonical(entry)]));
}
