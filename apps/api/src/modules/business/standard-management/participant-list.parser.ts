import { normalizeBusinessRelationText } from "../../../business/business-relation-matching";

const STRONG_DELIMITERS = new Set(["、", "，", ",", "；", ";"]);
const OPEN_PARENS = new Set(["（", "("]);
const CLOSE_PARENS = new Set(["）", ")"]);
const UNICODE_SPACES = /[\u00a0\u2000-\u200b\u202f\u205f\u3000]/g;
const HORIZONTAL_SPACES = " \\t\\u00a0\\u2000-\\u200b\\u202f\\u205f\\u3000";

export interface ParsedParticipantEntry {
  originalName: string;
  cleanedName: string;
  duplicateInput: boolean;
}

export interface ParticipantParseResult {
  names: string[];
  entries: ParsedParticipantEntry[];
  duplicateInputCount: number;
}

function hasTopLevelStrongDelimiter(value: string): boolean {
  let depth = 0;
  for (const character of value) {
    if (OPEN_PARENS.has(character)) depth += 1;
    else if (CLOSE_PARENS.has(character)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && STRONG_DELIMITERS.has(character)) return true;
  }
  return false;
}

function splitTopLevel(value: string, strongMode: boolean): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  const flush = (): void => {
    parts.push(current);
    current = "";
  };
  for (const character of value) {
    if (OPEN_PARENS.has(character)) {
      depth += 1;
      current += character;
      continue;
    }
    if (CLOSE_PARENS.has(character)) {
      depth = Math.max(0, depth - 1);
      current += character;
      continue;
    }
    if (depth === 0 && (STRONG_DELIMITERS.has(character) || (!strongMode && character === "\n"))) {
      flush();
      continue;
    }
    current += character;
  }
  flush();
  return parts;
}

function cleanParticipantName(value: string): string {
  return value
    .replace(UNICODE_SPACES, " ")
    .trim()
    .replace(/^[、,，;；。.\s]+/, "")
    .replace(/[、,，;；。.\s]+$/, "")
    .trim();
}

export function parseParticipantNames(rawText: string): ParticipantParseResult {
  const normalizedLines = rawText.replace(/\r\n?/g, "\n");
  const strongMode = hasTopLevelStrongDelimiter(normalizedLines);
  const prepared = strongMode
    ? normalizedLines.replace(new RegExp(`[${HORIZONTAL_SPACES}]*\\n[${HORIZONTAL_SPACES}]*`, "g"), "")
    : normalizedLines;
  const seen = new Set<string>();
  const names: string[] = [];
  const entries: ParsedParticipantEntry[] = [];
  let duplicateInputCount = 0;

  for (const original of splitTopLevel(prepared, strongMode)) {
    const cleanedName = cleanParticipantName(original);
    if (!cleanedName) continue;
    const key = normalizeBusinessRelationText(cleanedName);
    if (!key) continue;
    const duplicateInput = seen.has(key);
    if (duplicateInput) duplicateInputCount += 1;
    else {
      seen.add(key);
      names.push(cleanedName);
    }
    entries.push({ originalName: original.trim(), cleanedName, duplicateInput });
  }

  return { names, entries, duplicateInputCount };
}
