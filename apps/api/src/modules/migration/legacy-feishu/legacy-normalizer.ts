import type { NormalizedValue, RecordClassificationDecision } from "./migration.types";

export function normalizeEntityText(raw: string): NormalizedValue {
  const normalized = raw
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .join("")
    .replace(/[\t ]+/g, " ")
    .trim();
  return { raw, normalized, rules: ["NFKC", "TRIM", "COLLAPSE_HORIZONTAL_WHITESPACE", "REMOVE_WRAPPED_ENTITY_LINE_BREAKS"] };
}

export function normalizedMatchKey(value: string): string {
  return normalizeEntityText(value).normalized.toLocaleLowerCase("en-US");
}

export function richText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => {
    if (typeof part === "string") return part;
    if (typeof part === "object" && part !== null && !Array.isArray(part)) {
      const text = (part as Record<string, unknown>).text;
      return typeof text === "string" ? text : "";
    }
    return "";
  }).join("");
}

export function normalizedNotes(value: unknown): { raw: string; normalized: string | null } {
  const raw = richText(value);
  const normalized = raw.normalize("NFKC").replace(/\r\n?/g, "\n").trim();
  return { raw, normalized: normalized || null };
}

export function normalizedTextValue(value: unknown): { raw: string; normalized: string | null } {
  const raw = typeof value === "object" && value !== null && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).fullPhoneNum === "string"
    ? (value as Record<string, unknown>).fullPhoneNum as string
    : richText(value);
  const normalized = normalizeEntityText(raw).normalized;
  return { raw, normalized: normalized || null };
}

export function dateOnly(value: unknown, timezone: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number" ? new Date(value) : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function classifyRecord(input: {
  identityValues: string[];
  formalEvidence: string[];
  formalEvidenceComplete: boolean;
}): RecordClassificationDecision {
  if (input.identityValues.some((value) => /(?:测试|示例|\btest\b|\bdemo\b)/iu.test(value))) {
    return {
      classification: "TEST",
      evidence: ["EXPLICIT_TEST_MARKER_IN_IDENTITY"],
      reason: "单位或标准身份字段命中冻结的显式测试/示例标记",
    };
  }
  if (input.identityValues.some((value) => !normalizeEntityText(value).normalized)) {
    return {
      classification: "UNKNOWN",
      evidence: input.formalEvidence,
      reason: "必要身份字段为空，无法确定正式/测试分类",
    };
  }
  if (input.formalEvidenceComplete && input.formalEvidence.length > 0) {
    return {
      classification: "FORMAL",
      evidence: input.formalEvidence,
      reason: "满足冻结的正向 Legacy 业务来源证据；不是因未命中测试标记而默认判定",
    };
  }
  return {
    classification: "UNKNOWN",
    evidence: input.formalEvidence,
    reason: "未取得完整的正向 Legacy 业务来源证据；禁止仅因未命中测试标记而判为正式",
  };
}
