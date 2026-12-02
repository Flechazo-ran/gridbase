import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

import type {
  LegacyAutomationSummary,
  LegacyField,
  LegacyFormSummary,
  LegacyRecord,
  LegacySnapshot,
  LegacySourceFingerprint,
  LegacyTableSnapshot,
  LegacyView,
} from "./migration.types";

const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const MAX_DECOMPRESSED_SECTION_BYTES = 64 * 1024 * 1024;

type JsonRecord = Record<string, unknown>;

export class LegacyReader {
  async fingerprint(sourcePath: string): Promise<LegacySourceFingerprint> {
    const absolutePath = await realpath(sourcePath);
    const metadata = await stat(absolutePath);
    if (!metadata.isFile()) throw new Error("LEGACY_SOURCE_NOT_A_FILE");
    if (metadata.size > MAX_SOURCE_BYTES) throw new Error("LEGACY_SOURCE_TOO_LARGE");
    const bytes = await readFile(absolutePath);
    return {
      absolutePath,
      size: metadata.size,
      modifiedAt: metadata.mtime.toISOString(),
      modifiedAtEpochMs: metadata.mtimeMs,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      format: "FEISHU_BASE_JSON_GZIP_SNAPSHOT",
    };
  }

  async read(sourcePath: string): Promise<LegacySnapshot> {
    const before = await this.fingerprint(sourcePath);
    const outer = this.object(JSON.parse(await readFile(before.absolutePath, "utf8")), "LEGACY_OUTER_INVALID");
    const snapshotEntries = this.decompressJson(outer.gzipSnapshot, "gzipSnapshot");
    if (!Array.isArray(snapshotEntries)) throw new Error("LEGACY_SNAPSHOT_INVALID");
    const tables = snapshotEntries.map((entry, index) => this.readTable(entry, index));
    const firstSchema = this.object(this.object(snapshotEntries[0], "LEGACY_SCHEMA_MISSING").schema, "LEGACY_SCHEMA_MISSING");
    const base = this.object(firstSchema.base, "LEGACY_BASE_METADATA_MISSING");
    const automations = this.readAutomations(this.decompressJson(outer.gzipAutomation, "gzipAutomation", []));
    const forms = this.readForms(this.decompressJson(outer.gzipFormConfigs, "gzipFormConfigs", []));
    const extraInfo = this.decompressJson(outer.gzipExtraInfo, "gzipExtraInfo", {});
    const after = await this.fingerprint(sourcePath);
    if (before.sha256 !== after.sha256 || before.size !== after.size || before.modifiedAtEpochMs !== after.modifiedAtEpochMs) {
      throw new Error("LEGACY_SOURCE_CHANGED_DURING_READ");
    }
    const ids = tables.map((table) => table.id);
    if (new Set(ids).size !== ids.length) throw new Error("LEGACY_TABLE_DUPLICATE");
    return {
      fingerprint: before,
      base: {
        name: this.string(base.name),
        timezone: this.string(base.timezone) || "Asia/Shanghai",
        schemaVersion: this.numberOrNull(base.schemaVersion),
        signaturePresent: typeof outer.sign === "string" && outer.sign.length > 0,
      },
      tables,
      automations,
      forms,
      extraInfoKeys: this.isObject(extraInfo) ? Object.keys(extraInfo).sort() : [],
    };
  }

  private readTable(value: unknown, index: number): LegacyTableSnapshot {
    const entry = this.object(value, `LEGACY_TABLE_ENTRY_INVALID:${index}`);
    const schema = this.object(entry.schema, `LEGACY_TABLE_SCHEMA_INVALID:${index}`);
    const data = this.object(schema.data, `LEGACY_TABLE_DATA_INVALID:${index}`);
    const table = this.object(data.table, `LEGACY_TABLE_METADATA_INVALID:${index}`);
    const meta = this.object(table.meta, `LEGACY_TABLE_META_INVALID:${index}`);
    const id = this.string(meta.id);
    const tableMap = this.object(schema.tableMap, `LEGACY_TABLE_MAP_INVALID:${index}`);
    const tableMapEntry = this.object(tableMap[id], `LEGACY_TABLE_NAME_MISSING:${id}`);
    const primaryFieldId = this.string(table.primaryKey);
    const fields = Object.entries(this.object(table.fieldMap, `LEGACY_FIELD_MAP_INVALID:${id}`)).map(([fieldId, raw]) => {
      const field = this.object(raw, `LEGACY_FIELD_INVALID:${fieldId}`);
      const result: LegacyField = {
        id: fieldId,
        name: this.string(field.name),
        type: this.numberOrNull(field.type) ?? -1,
        property: this.isObject(field.property) ? field.property : {},
        isPrimary: fieldId === primaryFieldId,
      };
      return result;
    });
    const views = Object.entries(this.object(table.viewMap, `LEGACY_VIEW_MAP_INVALID:${id}`)).map(([viewId, raw]) => {
      const view = this.object(raw, `LEGACY_VIEW_INVALID:${viewId}`);
      const result: LegacyView = {
        id: viewId,
        name: this.string(view.name),
        type: this.numberOrNull(view.type) ?? -1,
        property: this.isObject(view.property) ? view.property : {},
      };
      return result;
    });
    const records = Object.entries(this.object(data.recordMap, `LEGACY_RECORD_MAP_INVALID:${id}`)).map(([recordId, raw]) => {
      const cells = this.object(raw, `LEGACY_RECORD_INVALID:${recordId}`);
      const result: LegacyRecord = { id: recordId, cells: cells as LegacyRecord["cells"] };
      return result;
    });
    return {
      id,
      name: this.string(tableMapEntry.name),
      primaryFieldId,
      fields,
      views,
      records,
      recordMeta: this.isObject(data.recordMeta) ? data.recordMeta : {},
      schemaVersion: this.numberOrNull(meta.schemaVersion),
      revision: this.numberOrNull(meta.rev),
    };
  }

  private readAutomations(value: unknown): LegacyAutomationSummary[] {
    if (!Array.isArray(value)) throw new Error("LEGACY_AUTOMATION_INVALID");
    return value.map((raw, index) => {
      const item = this.object(raw, `LEGACY_AUTOMATION_INVALID:${index}`);
      return {
        id: this.string(item.id),
        triggerName: this.string(item.trigger_name),
        status: item.status ?? null,
        deleted: Boolean(item.delete_flag),
        nodeSchemaPresent: item.nodeSchema !== undefined && item.nodeSchema !== null,
      };
    });
  }

  private readForms(value: unknown): LegacyFormSummary[] {
    if (!Array.isArray(value)) throw new Error("LEGACY_FORMS_INVALID");
    return value.map((raw, index) => {
      const item = this.object(raw, `LEGACY_FORM_INVALID:${index}`);
      return { tableId: this.string(item.tableID), viewId: this.string(item.viewID), shareType: item.shareType ?? null };
    });
  }

  private decompressJson(value: unknown, name: string, fallback?: unknown): unknown {
    if (value === undefined || value === null || value === "") {
      if (fallback !== undefined) return fallback;
      throw new Error(`LEGACY_SECTION_MISSING:${name}`);
    }
    if (typeof value !== "string") throw new Error(`LEGACY_SECTION_INVALID:${name}`);
    const compressed = Buffer.from(value, "base64");
    const output = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_SECTION_BYTES });
    return JSON.parse(output.toString("utf8"));
  }

  private object(value: unknown, code: string): JsonRecord {
    if (!this.isObject(value)) throw new Error(code);
    return value;
  }

  private isObject(value: unknown): value is JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  private string(value: unknown): string { return typeof value === "string" ? value : ""; }
  private numberOrNull(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
}
