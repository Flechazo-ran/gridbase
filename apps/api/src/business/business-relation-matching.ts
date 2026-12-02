import type { JsonValue } from "@internal-multitable/shared";

import type { Prisma } from "../generated/prisma/client";

export const normalizeBusinessRelationText = (value: string): string => value
  .normalize("NFKC")
  .replace(/\r\n?/g, "\n")
  .replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .toLocaleLowerCase("zh-CN");

const dataObject = (value: Prisma.JsonValue): Record<string, JsonValue> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, JsonValue>
    : {};

const stringValue = (value: JsonValue | undefined): string => typeof value === "string" ? value : "";

export function relationCandidates(
  rows: Array<{ id: string; data: Prisma.JsonValue }>,
  primaryFieldId: string,
  original: string,
): Array<{ id: string; label: string }> {
  const exact = rows.flatMap((record) => {
    const label = stringValue(dataObject(record.data)[primaryFieldId]);
    return label === original ? [{ id: record.id, label }] : [];
  });
  if (exact.length > 0) return exact;
  const key = normalizeBusinessRelationText(original);
  return rows.flatMap((record) => {
    const label = stringValue(dataObject(record.data)[primaryFieldId]);
    return normalizeBusinessRelationText(label) === key ? [{ id: record.id, label }] : [];
  });
}

export function relationCandidatesByFields(
  rows: Array<{ id: string; data: Prisma.JsonValue }>,
  primaryFieldId: string,
  alternateFieldIds: string[],
  original: string,
): Array<{ id: string; label: string }> {
  const tiers = [
    { fields: [primaryFieldId], normalized: false },
    { fields: alternateFieldIds, normalized: false },
    { fields: [primaryFieldId], normalized: true },
    { fields: alternateFieldIds, normalized: true },
  ];
  for (const tier of tiers) {
    const key = tier.normalized ? normalizeBusinessRelationText(original) : original;
    const matches = rows.flatMap((record) => {
      const data = dataObject(record.data);
      const matched = tier.fields.some((fieldId) => {
        const candidate = stringValue(data[fieldId]);
        return tier.normalized ? normalizeBusinessRelationText(candidate) === key : candidate === key;
      });
      if (!matched) return [];
      return [{ id: record.id, label: stringValue(data[primaryFieldId]) || "未命名记录" }];
    });
    if (matches.length > 0) return matches;
  }
  return [];
}
