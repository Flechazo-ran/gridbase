import { HttpStatus, Injectable } from "@nestjs/common";

import { AUDIT_ACTIONS, AUDIT_RESOURCE_TYPES, type AuditListResponse, type AuditLogDetailDto, type AuditLogDto, type JsonValue } from "@internal-multitable/shared";
import { ApiException } from "../../common/api.exception";
import type { AuditLog, Prisma } from "../../generated/prisma/client";
import { PrismaService } from "../../database/prisma.service";

type AuditRow = AuditLog & { user?: { id: string; username: string; displayName: string } | null };

const ENTITY_TO_RESOURCE: Record<string, string> = {
  data_table: "table", data_field: "field", field_option: "field", view: "view", record: "record", attachment: "attachment", record_attachment: "attachment", table_permissions: "permission", user: "user", import: "import", export: "export", migration: "migration",
};
const RESOURCE_TO_ENTITIES: Record<string, string[]> = {
  table: ["data_table"], field: ["data_field", "field_option"], record: ["record"], view: ["view"], attachment: ["attachment", "record_attachment"], permission: ["table_permissions"], user: ["user"], import: ["import"], export: ["export"], migration: ["migration"],
};
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

@Injectable()
export class AuditAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list(input: { page: number; pageSize: number; actorId?: string; action?: string; resourceType?: string; tableId?: string; recordId?: string; from?: string; to?: string; search?: string }): Promise<AuditListResponse> {
    if (input.action && !AUDIT_ACTIONS.includes(input.action as never)) throw this.invalidQuery("Audit action 不合法");
    if (input.resourceType && !AUDIT_RESOURCE_TYPES.includes(input.resourceType as never)) throw this.invalidQuery("Audit resourceType 不合法");
    const from = this.parseDate(input.from, "from");
    const to = this.parseDate(input.to, "to");
    if (from && to && from > to) throw this.invalidQuery("Audit 时间范围不合法");
    const search = input.search?.trim();
    const actorMatches = search ? await this.prisma.user.findMany({ where: { OR: [{ username: { contains: search, mode: "insensitive" } }, { displayName: { contains: search, mode: "insensitive" } }] }, select: { id: true } }) : [];
    const resourceFilters: Prisma.AuditLogWhereInput[] = input.resourceType ? [
      { metadata: { path: ["resourceType"], equals: input.resourceType } },
      ...(RESOURCE_TO_ENTITIES[input.resourceType] ?? []).map((entityType) => ({ metadata: { path: ["entityType"], equals: entityType } })),
    ] : [];
    const where: Prisma.AuditLogWhereInput = {
      ...(input.actorId ? { userId: input.actorId } : {}),
      ...(input.action ? { action: input.action } : {}),
      ...(input.tableId ? { tableId: input.tableId } : {}),
      ...(input.recordId ? { recordId: input.recordId } : {}),
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(resourceFilters.length ? { AND: [{ OR: resourceFilters }] } : {}),
      ...(search ? { OR: [
        ...(actorMatches.length ? [{ userId: { in: actorMatches.map((actor) => actor.id) } }] : []),
        { action: { contains: search, mode: "insensitive" } },
        { metadata: { path: ["displayName"], string_contains: search } },
        { metadata: { path: ["recordDisplay"], string_contains: search } },
        { metadata: { path: ["tableName"], string_contains: search } },
        { metadata: { path: ["filename"], string_contains: search } },
        { metadata: { path: ["eventType"], string_contains: search } },
      ] } : {}),
    };
    const skip = (input.page - 1) * input.pageSize;
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: input.pageSize }),
      this.prisma.auditLog.count({ where }),
    ]);
    const actorIds = [...new Set(rows.flatMap((row) => row.userId ? [row.userId] : []))];
    const actors = await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, username: true, displayName: true } });
    const byId = new Map(actors.map((actor) => [actor.id, actor]));
    return { items: rows.map((row) => this.toDto({ ...row, user: row.userId ? byId.get(row.userId) ?? null : null })), total, page: input.page, pageSize: input.pageSize };
  }

  async detail(id: string): Promise<AuditLogDetailDto> {
    if (!/^\d+$/.test(id)) throw new ApiException(HttpStatus.NOT_FOUND, "AUDIT_LOG_NOT_FOUND", "Audit 日志不存在");
    const row = await this.prisma.auditLog.findUnique({ where: { id: BigInt(id) } });
    if (!row) throw new ApiException(HttpStatus.NOT_FOUND, "AUDIT_LOG_NOT_FOUND", "Audit 日志不存在");
    const actor = row.userId ? await this.prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, username: true, displayName: true } }) : null;
    return this.toDetail({ ...row, user: actor });
  }

  private toDto(row: AuditRow): AuditLogDto {
    const metadata = this.object(this.sanitize(row.metadata)) as Record<string, JsonValue>;
    const raw = this.object(metadata);
    const resourceType = typeof raw.resourceType === "string" ? raw.resourceType as AuditLogDto["resourceType"] : this.resourceFromEntity(raw.entityType);
    const resourceId = this.stringValue(raw.resourceId) ?? this.stringValue(raw.viewId) ?? this.stringValue(raw.fieldId) ?? this.stringValue(raw.attachmentId) ?? row.recordId ?? row.tableId ?? null;
    return { id: row.id.toString(), action: row.action as AuditLogDto["action"], actor: { id: row.user?.id ?? row.userId ?? null, username: row.user?.username ?? null, displayName: row.user?.displayName ?? null }, resourceType, resourceId, tableId: row.tableId, recordId: row.recordId, summary: this.stringValue(raw.displayName) ?? this.stringValue(raw.recordDisplay) ?? this.stringValue(raw.tableName) ?? this.stringValue(raw.filename) ?? this.stringValue(raw.eventType), metadata, createdAt: row.createdAt.toISOString() };
  }

  private toDetail(row: AuditRow): AuditLogDetailDto {
    return { ...this.toDto(row), before: row.beforeData === null ? null : this.sanitize(row.beforeData), after: row.afterData === null ? null : this.sanitize(row.afterData), ipAddress: row.ipAddress };
  }

  private sanitize(value: unknown, key = ""): JsonValue {
    const normalized = key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
    if (/(password|session|token|cookie|secret|authorization|storagekey|storagepath|filesystem|filepath|absolutepath|binary|bytes|buffer|hash|sha256|digest)/i.test(normalized) || normalized === "path") return "[REDACTED]";
    if (typeof value === "bigint") return value.toString();
    if (Array.isArray(value)) return value.map((entry) => this.sanitize(entry));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([entryKey, entryValue]) => [entryKey, this.sanitize(entryValue, entryKey)]));
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) return value;
    return null;
  }
  private object(value: unknown): Record<string, unknown> { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
  private stringValue(value: unknown): string | null { return typeof value === "string" ? value : null; }
  private resourceFromEntity(value: unknown): AuditLogDto["resourceType"] { return typeof value === "string" ? ENTITY_TO_RESOURCE[value] as AuditLogDto["resourceType"] ?? null : null; }
  private parseDate(value: string | undefined, field: string): Date | undefined {
    if (value === undefined) return undefined;
    if (!ISO_DATETIME.test(value)) throw this.invalidQuery("Audit 时间参数必须是明确的 ISO date-time", { field });
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw this.invalidQuery("Audit 时间参数不合法", { field });
    return parsed;
  }
  private invalidQuery(message: string, details: Record<string, unknown> = {}): ApiException {
    return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_AUDIT_QUERY", message, details);
  }
}
