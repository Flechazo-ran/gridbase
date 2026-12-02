import { HttpStatus } from "@nestjs/common";
import { Transform } from "class-transformer";

import { ApiException } from "../../../common/api.exception";

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function assertSafeRecordData(value: unknown): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const dangerousKey = Object.keys(value).find((key) => DANGEROUS_KEYS.has(key));
    if (dangerousKey) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        "FIELD_NOT_FOUND",
        "字段不存在或已删除",
        { fieldId: dangerousKey },
      );
    }
  }
}

export function assertSafeRecordBody(rawBody: Buffer | undefined): void {
  if (!rawBody) return;
  try {
    const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      assertSafeRecordData((parsed as { data?: unknown }).data);
    }
  } catch (error: unknown) {
    if (error instanceof ApiException) throw error;
  }
}

export function assertSafeBatchWriteBody(rawBody: Buffer | undefined): void {
  if (!rawBody) return;
  try {
    const parsed: unknown = JSON.parse(rawBody.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const body = parsed as { updates?: unknown; creates?: unknown };
    for (const collection of [body.updates, body.creates]) {
      if (!Array.isArray(collection)) continue;
      for (const item of collection) {
        if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          assertSafeRecordData((item as { data?: unknown }).data);
        }
      }
    }
  } catch (error: unknown) {
    if (error instanceof ApiException) throw error;
  }
}

export function TransformRecordData() {
  return Transform(({ value }: { value: unknown }) => {
    assertSafeRecordData(value);
    return value;
  });
}
