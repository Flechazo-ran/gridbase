import { createHash } from "node:crypto";

import {
  LEGACY_MIGRATION_MAPPING_VERSION,
  LEGACY_TABLE_NAMES,
  TARGET_SCHEMA_FINGERPRINT,
  UNRESOLVED_RESOLUTION_FINGERPRINT,
  migrationRunId,
} from "./migration.constants";
import { auditLegacyFields } from "./legacy-field-audit";
import {
  classifyRecord,
  dateOnly,
  finiteNumber,
  normalizeEntityText,
  normalizedMatchKey,
  normalizedNotes,
  normalizedTextValue,
  richText,
} from "./legacy-normalizer";
import type {
  LegacyCell,
  LegacyField,
  LegacyRecord,
  LegacySnapshot,
  LegacyTableAssessment,
  LegacyTableSnapshot,
  MappedContract,
  MappedParticipant,
  MigrationIssue,
  MigrationPreview,
} from "./migration.types";

interface MappingContext {
  snapshot: LegacySnapshot;
  tables: Map<string, LegacyTableSnapshot>;
  issues: MigrationIssue[];
}

export class LegacyMapper {
  map(snapshot: LegacySnapshot): MigrationPreview {
    const context: MappingContext = {
      snapshot,
      tables: new Map(snapshot.tables.map((table) => [table.name, table])),
      issues: [],
    };
    const contracts = this.mapContracts(context);
    const participants = this.mapParticipants(context, contracts);
    this.validateMirrors(context);
    const assessments = snapshot.tables.map((table) => this.assessTable(table));
    this.validateUnmappedData(context, assessments);
    const reviewIssues = context.issues.filter((issue) => issue.severity === "REVIEW" || issue.severity === "ERROR");
    return {
      mappingVersion: LEGACY_MIGRATION_MAPPING_VERSION,
      sourceFingerprint: snapshot.fingerprint,
      targetSchemaFingerprint: TARGET_SCHEMA_FINGERPRINT,
      migrationRunId: migrationRunId(snapshot.fingerprint.sha256, UNRESOLVED_RESOLUTION_FINGERPRINT),
      resolutionFingerprint: null,
      decisionVersion: null,
      resolutionApplied: false,
      expectedCounts: null,
      relationExpectation: null,
      status: reviewIssues.length > 0 ? "PREVIEW_READY_WITH_MANUAL_REVIEW" : "PREVIEW_READY",
      tableAssessments: assessments,
      contracts,
      participants,
      issues: context.issues,
      counts: {
        sourceTables: snapshot.tables.length,
        sourceRecords: snapshot.tables.reduce((sum, table) => sum + table.records.length, 0),
        contractsReady: contracts.filter((row) => row.status === "READY").length,
        contractsReview: contracts.filter((row) => row.status === "REVIEW").length,
        contractsExcluded: contracts.filter((row) => row.status === "EXCLUDED").length,
        participantsReady: participants.filter((row) => row.status === "READY").length,
        participantsReview: participants.filter((row) => row.status === "REVIEW").length,
        participantsExcluded: participants.filter((row) => row.status === "EXCLUDED").length,
        participantsWithNoContract: participants.filter((row) => row.matchedContractSourceRecordIds.length === 0).length,
        participantsWithOneContract: participants.filter((row) => row.matchedContractSourceRecordIds.length === 1).length,
        participantsWithMultipleContracts: participants.filter((row) => row.matchedContractSourceRecordIds.length > 1).length,
        manualReviewItems: reviewIssues.length,
      },
    };
  }

  private mapContracts(context: MappingContext): MappedContract[] {
    const table = this.requiredTable(context, LEGACY_TABLE_NAMES.contracts);
    const unitReference = this.requiredTable(context, LEGACY_TABLE_NAMES.units);
    const standardReference = this.requiredTable(context, LEGACY_TABLE_NAMES.standards);
    const customerMirrorReferences = this.sourceReferenceCounts(
      this.requiredTable(context, LEGACY_TABLE_NAMES.customerMirror),
    );
    const contractMirrorReferences = this.sourceReferenceCounts(
      this.requiredTable(context, LEGACY_TABLE_NAMES.contractMirror),
    );
    const fields = {
      customerUnit: this.requiredField(table, "单位名称"),
      standardName: this.requiredField(table, "标准"),
      signedDate: this.requiredField(table, "签订时间"),
      contractAmount: this.requiredField(table, "合同金额"),
      paidAmount: this.requiredField(table, "已支付金额"),
      contractContact: this.requiredField(table, "合同联系人"),
      phone: this.requiredField(table, "电话"),
      email: this.requiredField(table, "邮箱"),
      notes: this.requiredField(table, "备注"),
      attachments: this.requiredField(table, "附件"),
    };
    const rows = table.records.map((record): MappedContract => {
      const issues: MigrationIssue[] = [];
      const unitIds = this.relationIds(this.cellValue(record, fields.customerUnit));
      const standardIds = this.relationIds(this.cellValue(record, fields.standardName));
      const unitRaw = unitIds.length === 1 ? this.primaryText(unitReference, unitIds[0]!) : "";
      const standardRaw = standardIds.length === 1 ? this.primaryText(standardReference, standardIds[0]!) : "";
      if (unitIds.length !== 1 || !unitRaw) issues.push(this.rowIssue("CONTRACT_REFERENCE_INVALID", "REVIEW", "CONTRACT", table, record, "合同单位引用必须唯一且可解析", { referenceCount: unitIds.length }));
      if (standardIds.length !== 1 || !standardRaw) issues.push(this.rowIssue("CONTRACT_STANDARD_REFERENCE_INVALID", "REVIEW", "CONTRACT", table, record, "合同标准引用必须唯一且可解析", { referenceCount: standardIds.length }));
      const customerUnit = normalizeEntityText(unitRaw);
      const standardName = normalizeEntityText(standardRaw);
      const signedDateRaw = this.cellValue(record, fields.signedDate);
      const signedDate = dateOnly(signedDateRaw, context.snapshot.base.timezone);
      if (signedDateRaw !== null && signedDateRaw !== undefined && !signedDate) issues.push(this.rowIssue("CONTRACT_DATE_INVALID", "REVIEW", "CONTRACT", table, record, "签订时间无法确定性转换为日期"));
      const amountRaw = this.cellValue(record, fields.contractAmount);
      const paidRaw = this.cellValue(record, fields.paidAmount);
      const contractAmount = finiteNumber(amountRaw);
      const paidAmount = finiteNumber(paidRaw);
      if (amountRaw !== null && amountRaw !== undefined && contractAmount === null) issues.push(this.rowIssue("CONTRACT_AMOUNT_INVALID", "REVIEW", "CONTRACT", table, record, "合同金额不是有限数值"));
      if (paidRaw !== null && paidRaw !== undefined && paidAmount === null) issues.push(this.rowIssue("PAID_AMOUNT_INVALID", "REVIEW", "CONTRACT", table, record, "已支付金额不是有限数值"));
      const contractContact = normalizedTextValue(this.cellValue(record, fields.contractContact));
      const phone = normalizedTextValue(this.cellValue(record, fields.phone));
      const email = normalizedTextValue(this.cellValue(record, fields.email));
      const notes = normalizedNotes(this.cellValue(record, fields.notes));
      const attachmentValue = this.cellValue(record, fields.attachments);
      const attachmentCount = Array.isArray(attachmentValue) ? attachmentValue.length : 0;
      if (attachmentCount > 0) issues.push(this.rowIssue("LEGACY_ATTACHMENT_REVIEW_REQUIRED", "REVIEW", "CONTRACT", table, record, "Legacy 附件只做清单审计，Legacy migrationA 不读取或迁移附件 bytes", { attachmentCount }));
      const formalEvidenceChecks = [
        ["SOURCE_OF_TRUTH_CONTRACT_ROW", true],
        ["UNIT_REFERENCE_UNIQUE_RESOLVED", unitIds.length === 1 && Boolean(unitRaw)],
        ["STANDARD_REFERENCE_UNIQUE_RESOLVED", standardIds.length === 1 && Boolean(standardRaw)],
        ["SIGNED_DATE_PRESENT_AND_VALID", signedDateRaw !== null && signedDateRaw !== undefined && signedDateRaw !== "" && signedDate !== null],
        ["CONTRACT_AMOUNT_PRESENT_AND_FINITE", amountRaw !== null && amountRaw !== undefined && amountRaw !== "" && contractAmount !== null],
        ["PAID_AMOUNT_FINITE_OR_BLANK", paidRaw === null || paidRaw === undefined || paidRaw === "" || paidAmount !== null],
        ["CUSTOMER_MIRROR_REFERENCES_SOURCE_EXACTLY_ONCE", customerMirrorReferences.get(record.id) === 1],
        ["CONTRACT_MIRROR_REFERENCES_SOURCE_EXACTLY_ONCE", contractMirrorReferences.get(record.id) === 1],
      ] as const;
      const classificationDecision = classifyRecord({
        identityValues: [customerUnit.normalized, standardName.normalized],
        formalEvidence: formalEvidenceChecks.filter(([, present]) => present).map(([evidence]) => evidence),
        formalEvidenceComplete: formalEvidenceChecks.every(([, present]) => present),
      });
      const classification = classificationDecision.classification;
      if (classification === "UNKNOWN") issues.push(this.rowIssue("CONTRACT_CLASSIFICATION_UNKNOWN", "REVIEW", "CONTRACT", table, record, "合同正式/测试分类无法确定"));
      const row: MappedContract = {
        sourceTableId: table.id,
        sourceRecordId: record.id,
        sourceRecordFingerprint: this.sourceRecordFingerprint(record),
        classification,
        classificationEvidence: classificationDecision.evidence,
        classificationReason: classificationDecision.reason,
        status: classification === "TEST" ? "EXCLUDED" : issues.some((issue) => issue.severity !== "WARNING") ? "REVIEW" : "READY",
        raw: {
          customerUnit: unitRaw,
          standardName: standardRaw,
          signedDate: signedDateRaw ?? null,
          contractAmount: amountRaw ?? null,
          paidAmount: paidRaw ?? null,
          contractContact: contractContact.raw,
          phone: phone.raw,
          email: email.raw,
          notes: notes.raw,
        },
        target: {
          customerUnit: customerUnit.normalized,
          standardName: standardName.normalized,
          signedDate,
          contractAmount,
          paidAmount,
          contractContact: contractContact.normalized,
          phone: phone.normalized,
          email: email.normalized,
          notes: notes.normalized,
        },
        normalizationRules: [...new Set([...customerUnit.rules, ...standardName.rules, "CONTRACT_TEXT_NFKC_TRIM", "DATE_TO_TARGET_TIMEZONE", "FINITE_NUMBER_ONLY"])],
        attachmentCount,
        issues,
      };
      if (classification === "TEST") {
        const issue = this.rowIssue("TEST_RECORD_EXCLUDED", "WARNING", "CONTRACT", table, record, "确定性测试标记命中，默认不进入正式迁移");
        row.issues.push(issue);
        context.issues.push(issue);
      }
      context.issues.push(...issues);
      return row;
    });
    const duplicateGroups = new Map<string, MappedContract[]>();
    for (const row of rows.filter((candidate) => candidate.status !== "EXCLUDED")) {
      const key = [
        normalizedMatchKey(row.target.customerUnit),
        normalizedMatchKey(row.target.standardName),
        row.target.signedDate ?? "",
        String(row.target.contractAmount ?? ""),
        String(row.target.paidAmount ?? ""),
      ].join("\u0000");
      duplicateGroups.set(key, [...(duplicateGroups.get(key) ?? []), row]);
    }
    for (const group of duplicateGroups.values()) {
      if (group.length < 2) continue;
      for (const row of group) {
        const issue: MigrationIssue = {
          code: "DUPLICATE_LIKE_CONTRACT_REVIEW",
          severity: "REVIEW",
          entityType: "CONTRACT",
          sourceTableId: row.sourceTableId,
          sourceRecordId: row.sourceRecordId,
          message: "合同关键值完全相同；保留每行且禁止自动合并，需要人工确认",
          details: { relatedSourceRecordIds: group.map((item) => item.sourceRecordId) },
        };
        row.issues.push(issue);
        row.status = "REVIEW";
        context.issues.push(issue);
      }
    }
    return rows;
  }

  private mapParticipants(context: MappingContext, contracts: MappedContract[]): MappedParticipant[] {
    const table = this.requiredTable(context, LEGACY_TABLE_NAMES.participants);
    const fields = {
      standardName: this.requiredField(table, "标准名称"),
      participantUnit: this.requiredField(table, "参编单位名称"),
      participantOrder: this.requiredField(table, "原始顺序"),
      importBatch: this.requiredField(table, "导入批次号"),
      notes: this.requiredField(table, "备注"),
    };
    const standardOptions = this.optionMap(fields.standardName);
    const contractMap = new Map<string, MappedContract[]>();
    for (const contract of contracts.filter((row) => row.status === "READY")) {
      const key = this.matchKey(contract.target.customerUnit, contract.target.standardName);
      contractMap.set(key, [...(contractMap.get(key) ?? []), contract]);
    }
    for (const matches of contractMap.values()) matches.sort((left, right) => {
      const leftDate = left.target.signedDate ? Date.parse(left.target.signedDate) : Number.POSITIVE_INFINITY;
      const rightDate = right.target.signedDate ? Date.parse(right.target.signedDate) : Number.POSITIVE_INFINITY;
      return leftDate - rightDate || left.sourceRecordId.localeCompare(right.sourceRecordId);
    });
    const rows = table.records.map((record): MappedParticipant => {
      const issues: MigrationIssue[] = [];
      const standardOptionId = this.cellValue(record, fields.standardName);
      const standardRaw = typeof standardOptionId === "string" ? standardOptions.get(standardOptionId) ?? "" : "";
      const participantRaw = richText(this.cellValue(record, fields.participantUnit));
      if (!standardRaw) issues.push(this.rowIssue("PARTICIPANT_STANDARD_OPTION_INVALID", "REVIEW", "PARTICIPANT", table, record, "参编标准 Option 无法解析", { optionIdPresent: typeof standardOptionId === "string" }));
      const standardName = normalizeEntityText(standardRaw);
      const participantUnit = normalizeEntityText(participantRaw);
      if (!participantUnit.normalized) issues.push(this.rowIssue("PARTICIPANT_UNIT_MISSING", "REVIEW", "PARTICIPANT", table, record, "参编单位为空"));
      const orderRaw = this.cellValue(record, fields.participantOrder);
      const order = typeof orderRaw === "number" && Number.isInteger(orderRaw) && orderRaw > 0 ? orderRaw : null;
      const notes = normalizedNotes(this.cellValue(record, fields.notes));
      const importBatch = richText(this.cellValue(record, fields.importBatch));
      const formalEvidenceChecks = [
        ["SOURCE_OF_TRUTH_PARTICIPATION_ROW", true],
        ["STANDARD_OPTION_RESOLVED", Boolean(standardRaw)],
        ["PARTICIPANT_UNIT_PRESENT", Boolean(participantUnit.normalized)],
      ] as const;
      const classificationDecision = classifyRecord({
        identityValues: [standardName.normalized, participantUnit.normalized],
        formalEvidence: formalEvidenceChecks.filter(([, present]) => present).map(([evidence]) => evidence),
        formalEvidenceComplete: formalEvidenceChecks.every(([, present]) => present),
      });
      const classification = classificationDecision.classification;
      if (classification === "UNKNOWN") issues.push(this.rowIssue("PARTICIPANT_CLASSIFICATION_UNKNOWN", "REVIEW", "PARTICIPANT", table, record, "参编记录正式/测试分类无法确定"));
      const matches = contractMap.get(this.matchKey(participantUnit.normalized, standardName.normalized)) ?? [];
      if (matches.length === 0) issues.push(this.rowIssue("PARTICIPANT_WITHOUT_CONTRACT", "WARNING", "PARTICIPANT", table, record, "无精确匹配合同；这是合法业务状态"));
      const row: MappedParticipant = {
        sourceTableId: table.id,
        sourceRecordId: record.id,
        sourceRecordFingerprint: this.sourceRecordFingerprint(record),
        classification,
        classificationEvidence: classificationDecision.evidence,
        classificationReason: classificationDecision.reason,
        status: classification === "TEST" ? "EXCLUDED" : issues.some((issue) => issue.severity !== "WARNING") ? "REVIEW" : "READY",
        raw: { standardName: standardRaw, participantUnit: participantRaw, participantOrder: orderRaw ?? null, importBatch, notes: notes.raw },
        target: { standardName: standardName.normalized, participantUnit: participantUnit.normalized, participantOrder: order, notes: notes.normalized },
        matchedContractSourceRecordIds: matches.map((contract) => contract.sourceRecordId),
        normalizationRules: [...new Set([...standardName.rules, ...participantUnit.rules, "EXACT_UNIT_AND_STANDARD_MATCH", "LATIN_CASE_INSENSITIVE_MATCH"])],
        issues,
      };
      if (classification === "TEST") {
        const issue = this.rowIssue("TEST_RECORD_EXCLUDED", "WARNING", "PARTICIPANT", table, record, "确定性测试标记命中，默认不进入正式迁移");
        row.issues.push(issue);
        context.issues.push(issue);
      }
      context.issues.push(...issues);
      return row;
    });
    this.validateParticipantDuplicates(context, rows);
    this.validateParticipantOrder(context, rows);
    return rows;
  }

  private validateParticipantDuplicates(context: MappingContext, rows: MappedParticipant[]): void {
    const groups = new Map<string, MappedParticipant[]>();
    for (const row of rows.filter((candidate) => candidate.status !== "EXCLUDED")) {
      const key = this.matchKey(row.target.participantUnit, row.target.standardName);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const row of group) {
        const issue: MigrationIssue = {
          code: "PARTICIPANT_DUPLICATE_IN_LEGACY",
          severity: "REVIEW",
          entityType: "PARTICIPANT",
          sourceTableId: row.sourceTableId,
          sourceRecordId: row.sourceRecordId,
          message: "同一标准与参编单位在 Legacy 中重复；禁止自动去重",
          details: { relatedSourceRecordIds: group.map((item) => item.sourceRecordId) },
        };
        row.issues.push(issue);
        row.status = "REVIEW";
        context.issues.push(issue);
      }
    }
  }

  private validateParticipantOrder(context: MappingContext, rows: MappedParticipant[]): void {
    const groups = new Map<string, MappedParticipant[]>();
    for (const row of rows.filter((candidate) => candidate.status !== "EXCLUDED")) {
      const key = normalizedMatchKey(row.target.standardName);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    for (const group of groups.values()) {
      const actual = group.map((row) => row.target.participantOrder);
      const sorted = actual.filter((value): value is number => value !== null).sort((left, right) => left - right);
      const completeSequence = sorted.length === group.length && sorted.every((value, index) => value === index + 1);
      if (completeSequence) continue;
      for (const row of group) {
        const issue: MigrationIssue = {
          code: "PARTICIPANT_ORDER_REVIEW_REQUIRED",
          severity: "REVIEW",
          entityType: "PARTICIPANT",
          sourceTableId: row.sourceTableId,
          sourceRecordId: row.sourceRecordId,
          message: "同一标准的原始顺序缺失、重复或不是完整 1..N；禁止自动重排",
          details: { sourceOrder: row.raw.participantOrder, importBatch: row.raw.importBatch || null, groupSize: group.length },
        };
        row.issues.push(issue);
        row.status = "REVIEW";
        context.issues.push(issue);
      }
    }
  }

  private validateMirrors(context: MappingContext): void {
    const contractTable = this.requiredTable(context, LEGACY_TABLE_NAMES.contracts);
    for (const mirrorName of [LEGACY_TABLE_NAMES.customerMirror, LEGACY_TABLE_NAMES.contractMirror]) {
      const mirror = this.requiredTable(context, mirrorName);
      const sourceField = this.requiredField(mirror, "来源记录");
      const referenced = mirror.records.flatMap((record) => this.relationIds(this.cellValue(record, sourceField)));
      const sourceIds = new Set(contractTable.records.map((record) => record.id));
      const invalid = referenced.filter((id) => !sourceIds.has(id));
      const missing = [...sourceIds].filter((id) => !referenced.includes(id));
      const duplicateCount = referenced.length - new Set(referenced).size;
      if (invalid.length === 0 && missing.length === 0 && duplicateCount === 0 && referenced.length === contractTable.records.length) continue;
      context.issues.push({
        code: "MIRROR_SOURCE_DISCREPANCY",
        severity: "WARNING",
        entityType: "TABLE",
        sourceTableId: mirror.id,
        message: `${mirror.name} 与合同 Source of Truth 的来源引用不一致；镜像仍不会直接导入`,
        details: { invalidReferences: invalid, missingSourceRecordIds: missing, duplicateCount },
      });
    }
  }

  private validateUnmappedData(context: MappingContext, assessments: LegacyTableAssessment[]): void {
    for (const table of assessments.filter((item) => item.classification === "UNKNOWN")) {
      context.issues.push({
        code: "UNKNOWN_TABLE",
        severity: table.recordCount > 0 ? "REVIEW" : "WARNING",
        entityType: "TABLE",
        sourceTableId: table.id,
        message: "未知 Legacy Table；存在业务记录时禁止在人工确认前忽略",
        details: { tableName: table.name, recordCount: table.recordCount },
      });
    }
    for (const field of auditLegacyFields(context.snapshot).filter((item) => item.disposition === "UNMAPPED_FIELD")) {
      context.issues.push({
        code: "UNMAPPED_FIELD",
        severity: field.nonblankCount > 0 ? "REVIEW" : "WARNING",
        entityType: "FIELD",
        sourceTableId: field.sourceTableId,
        message: "Legacy 字段没有冻结 Target Mapping；Legacy migrationB 前必须人工确认处理方式",
        details: {
          fieldId: field.sourceFieldId,
          fieldName: field.sourceFieldName,
          legacyType: field.legacyType,
          nonblankCount: field.nonblankCount,
          sampleSanitized: field.sampleSanitized,
        },
      });
    }
  }

  private assessTable(table: LegacyTableSnapshot): LegacyTableAssessment {
    const assessment = (() => {
      switch (table.name) {
        case LEGACY_TABLE_NAMES.contracts:
        case LEGACY_TABLE_NAMES.participants:
          return { classification: "SOURCE_OF_TRUTH" as const, reason: "映射为 Business configuration 两张 Target metadata Table 的 Records" };
        case LEGACY_TABLE_NAMES.customerMirror:
        case LEGACY_TABLE_NAMES.contractMirror:
          return { classification: "MIRROR" as const, reason: "由合同底表派生，仅用于一致性审计，不导入" };
        case LEGACY_TABLE_NAMES.standards:
        case LEGACY_TABLE_NAMES.units:
          return { classification: "REFERENCE" as const, reason: "只解析 Legacy Relation display 值，不创建独立 Target Table" };
        case LEGACY_TABLE_NAMES.participantImport:
          return { classification: "IMPORT_HELPER" as const, reason: "历史导入辅助记录，只作为顺序/批次证据，不导入" };
        default:
          return { classification: "UNKNOWN" as const, reason: "未命中冻结映射，需要人工审计" };
      }
    })();
    return { id: table.id, name: table.name, recordCount: table.records.length, ...assessment };
  }

  private requiredTable(context: MappingContext, name: string): LegacyTableSnapshot {
    const table = context.tables.get(name);
    if (!table) throw new Error(`LEGACY_REQUIRED_TABLE_MISSING:${name}`);
    return table;
  }

  private requiredField(table: LegacyTableSnapshot, name: string): LegacyField {
    const fields = table.fields.filter((field) => field.name === name);
    if (fields.length !== 1) throw new Error(`LEGACY_REQUIRED_FIELD_INVALID:${table.name}.${name}`);
    return fields[0]!;
  }

  private cellValue(record: LegacyRecord, field: LegacyField): unknown {
    const cell = record.cells[field.id];
    return cell && typeof cell === "object" && !Array.isArray(cell) ? (cell as LegacyCell).value : null;
  }

  private relationIds(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  }

  private sourceReferenceCounts(table: LegacyTableSnapshot): Map<string, number> {
    const sourceField = this.requiredField(table, "来源记录");
    const counts = new Map<string, number>();
    for (const sourceId of table.records.flatMap((record) => this.relationIds(this.cellValue(record, sourceField)))) {
      counts.set(sourceId, (counts.get(sourceId) ?? 0) + 1);
    }
    return counts;
  }

  private sourceRecordFingerprint(record: LegacyRecord): string {
    return createHash("sha256").update(JSON.stringify(this.canonical(record))).digest("hex");
  }

  private canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((entry) => this.canonical(entry));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, this.canonical(entry)]));
  }

  private primaryText(table: LegacyTableSnapshot, recordId: string): string {
    const record = table.records.find((candidate) => candidate.id === recordId);
    if (!record) return "";
    const field = table.fields.find((candidate) => candidate.id === table.primaryFieldId);
    return field ? richText(this.cellValue(record, field)) : "";
  }

  private optionMap(field: LegacyField): Map<string, string> {
    const options = Array.isArray(field.property.options) ? field.property.options : [];
    return new Map(options.flatMap((raw) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [];
      const option = raw as Record<string, unknown>;
      return typeof option.id === "string" && typeof option.name === "string" ? [[option.id, option.name] as const] : [];
    }));
  }

  private matchKey(unit: string, standard: string): string {
    return `${normalizedMatchKey(unit)}\u0000${normalizedMatchKey(standard)}`;
  }

  private rowIssue(
    code: string,
    severity: MigrationIssue["severity"],
    entityType: MigrationIssue["entityType"],
    table: LegacyTableSnapshot,
    record: LegacyRecord,
    message: string,
    details?: Record<string, unknown>,
  ): MigrationIssue {
    return { code, severity, entityType, sourceTableId: table.id, sourceRecordId: record.id, message, ...(details ? { details } : {}) };
  }
}
