import { Injectable } from "@nestjs/common";

import type { JsonValue } from "@internal-multitable/shared";

export interface DisplayField {
  id: string;
  fieldType: string;
  config: unknown;
  options: Array<{ id: string; label: string }>;
}

@Injectable()
export class RecordDisplayService {
  resolve(recordId: string, data: Record<string, JsonValue>, primaryFieldId: string | null, fields: DisplayField[]): string {
    if (!primaryFieldId || !Object.prototype.hasOwnProperty.call(data, primaryFieldId)) return "未命名记录";
    const value = data[primaryFieldId];
    const field = fields.find((candidate) => candidate.id === primaryFieldId);
    if (value === null || value === undefined || value === "") return "未命名记录";
    if (field?.fieldType === "single_select" && typeof value === "string") {
      return field.options.find((option) => option.id === value)?.label ?? "未知选项";
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
    return "未命名记录";
  }
}
