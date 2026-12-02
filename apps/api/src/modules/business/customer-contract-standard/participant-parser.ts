import { HttpStatus } from "@nestjs/common";

import { ApiException } from "../../../common/api.exception";

export interface ParsedParticipant {
  name: string;
  order: number;
}

export interface ParticipantParserOptions {
  maxParticipants?: number;
  maxTextLength?: number;
}

/** Parse the business paste format without changing the user's unit names. */
export function parseParticipantList(
  standardName: string,
  rawParticipantsText: string,
  options: ParticipantParserOptions = {},
): { normalizedStandardName: string; participants: ParsedParticipant[] } {
  const normalizedStandardName = normalizeBusinessText(standardName);
  const maxTextLength = options.maxTextLength ?? 50_000;
  const maxParticipants = options.maxParticipants ?? 500;
  if (!normalizedStandardName || typeof rawParticipantsText !== "string") {
    throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_INPUT_INVALID", "标准名称和参编单位名单不能为空");
  }
  if (rawParticipantsText.length > maxTextLength) {
    throw new ApiException(HttpStatus.BAD_REQUEST, "BUSINESS_INPUT_TOO_LARGE", "参编名单文本超过允许长度", { maxTextLength });
  }

  const usesDelimiter = rawParticipantsText.includes("、");
  const sourceTokens = usesDelimiter
    ? rawParticipantsText.split("、").map((token) => token.replace(/[\r\n]+/g, " "))
    : rawParticipantsText.split(/\r?\n/);
  const participants = sourceTokens
    .map((token) => normalizeBusinessText(token))
    .filter((token) => token.length > 0)
    .map((name, index) => ({ name, order: index + 1 }));
  if (participants.length === 0) {
    throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_INPUT_INVALID", "参编单位名单不能为空");
  }
  if (participants.length > maxParticipants) {
    throw new ApiException(HttpStatus.BAD_REQUEST, "BUSINESS_INPUT_TOO_LARGE", "单次参编单位数量超过允许上限", { maxParticipants });
  }

  const seen = new Set<string>();
  const duplicates = participants
    .map((participant) => participant.name)
    .filter((name) => {
      const key = normalizeMatchText(name);
      if (seen.has(key)) return true;
      seen.add(key);
      return false;
    });
  if (duplicates.length > 0) {
    throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_DUPLICATE_IN_INPUT", "名单中存在重复参编单位", { duplicates });
  }
  return { normalizedStandardName, participants };
}

export function normalizeBusinessText(value: string): string {
  return value.normalize("NFKC").trim().replace(/[\t ]+/g, " ");
}

export function normalizeMatchText(value: string): string {
  return normalizeBusinessText(value).toLocaleLowerCase("en-US");
}
