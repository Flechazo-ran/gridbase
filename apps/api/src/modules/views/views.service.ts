import { HttpStatus, Injectable } from "@nestjs/common";

import type { GridViewDto, JsonValue, PersonalViewDto, ViewConfig } from "@internal-multitable/shared";

import { ApiException } from "../../common/api.exception";
import type { Prisma } from "../../generated/prisma/client";
import { AuditWriter } from "../audit/audit-writer.service";
import type { AuthUserDto } from "../auth/auth.types";
import { PermissionService } from "../permissions/permissions.service";
import { RecordsRepository } from "../records/records.repository";
import { RelationsService } from "../relations/relations.service";
import type { AdminActionContext } from "../users/users.service";
import { QueryRecordsDto, type CreateViewDto, ReorderViewsDto, UpdateViewDto } from "./dto/view.dto";
import { RecordQueryService, type ValidatedQueryDefinition } from "./record-query.service";
import { ViewConfigValidator } from "./view-config.validator";
import { ViewsRepository, type ViewWithDefinition } from "./views.repository";

function hasPrismaCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

@Injectable()
export class ViewsService {
  constructor(
    private readonly repository: ViewsRepository,
    private readonly recordsRepository: RecordsRepository,
    private readonly queryService: RecordQueryService,
    private readonly configValidator: ViewConfigValidator,
    private readonly permissions: PermissionService,
    private readonly relations: RelationsService,
    private readonly auditWriter: AuditWriter,
  ) {}

  async list(tableId: string, user: AuthUserDto): Promise<GridViewDto[]> {
    await this.requireTable(tableId);
    await this.requireView(user, tableId);
    return this.toResponsesForUser(
      await this.repository.listActive(tableId),
      user,
    );
  }

  async get(viewId: string, user: AuthUserDto): Promise<GridViewDto> {
    const view = await this.requireViewEntity(viewId);
    await this.requireView(user, view.tableId);
    return (await this.toResponsesForUser([view], user))[0]!;
  }

  async getPersonal(tableId: string, user: AuthUserDto): Promise<PersonalViewDto | null> {
    await this.requireTable(tableId);
    await this.requireView(user, tableId);
    const saved = await this.repository.findPersonal(user.id, tableId);
    if (!saved) return null;
    return this.personalResponse(saved.userId, saved.tableId, saved.definition, saved.updatedAt);
  }

  async savePersonal(tableId: string, input: UpdateViewDto, user: AuthUserDto): Promise<PersonalViewDto> {
    await this.requireTable(tableId);
    await this.requireView(user, tableId);
    return this.repository.transaction(async (transaction) => {
      const fields = await this.recordsRepository.listActiveFields(tableId, transaction);
      const config = this.configValidator.normalize({ ...(input.config ?? {}), ...(input.aggregateSort ? { aggregateSort: input.aggregateSort } : {}) }, fields);
      const definition = await this.queryService.validateDefinition(tableId, {
        filterConjunction: config.filterConjunction,
        filters: input.filters ?? [],
        sorts: input.sorts ?? [],
        groups: input.groups ?? [],
      }, fields, user);
      const persisted = this.persistenceDefinition(definition);
      const storedDefinition = {
        config: config as unknown as Prisma.InputJsonObject,
        filters: persisted.filters as unknown as Prisma.InputJsonArray,
        sorts: persisted.sorts as unknown as Prisma.InputJsonArray,
        groups: persisted.groups as unknown as Prisma.InputJsonArray,
      } satisfies Prisma.InputJsonObject;
      const saved = await this.repository.upsertPersonal(user.id, tableId, storedDefinition, transaction);
      return this.personalResponse(saved.userId, saved.tableId, saved.definition, saved.updatedAt);
    });
  }

  async resetPersonal(tableId: string, user: AuthUserDto): Promise<{ success: true }> {
    await this.requireTable(tableId);
    await this.requireView(user, tableId);
    await this.repository.deletePersonal(user.id, tableId);
    return { success: true };
  }

  async create(tableId: string, input: CreateViewDto, user: AuthUserDto, context: AdminActionContext): Promise<GridViewDto> {
    await this.requireTable(tableId);
    await this.requireManage(user, tableId);
    try {
      return await this.repository.transaction(async (transaction) => {
        const fields = await this.recordsRepository.listActiveFields(tableId, transaction);
        const config = this.configValidator.normalize(input.config, fields);
        const definition = await this.queryService.validateDefinition(tableId, input, fields, user);
        const position = await this.repository.nextActivePosition(tableId, transaction);
        const created = await this.repository.create({
          tableId,
          name: input.name,
          type: "grid",
          position,
          config: config as unknown as Prisma.InputJsonObject,
          createdById: context.actorUserId,
        }, transaction);
        await this.repository.replaceDefinition(created.id, this.persistenceDefinition(definition), transaction);
        const saved = await this.requireViewEntity(created.id, transaction);
        await this.auditWriter.write({
          action: "CREATE",
          actorUserId: context.actorUserId,
          afterData: this.auditView(saved),
          ipAddress: context.ipAddress,
          metadata: { entityType: "view", eventType: "VIEW_CREATED", viewId: saved.id, tableId },
          tableId,
        }, transaction);
        return this.toResponse(saved);
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.nameExists();
      throw error;
    }
  }

  async update(viewId: string, input: UpdateViewDto, user: AuthUserDto, context: AdminActionContext): Promise<GridViewDto> {
    try {
      return await this.repository.transaction(async (transaction) => {
        const existing = await this.requireViewEntity(viewId, transaction);
        await this.requireManage(user, existing.tableId);
        const fields = await this.recordsRepository.listActiveFields(existing.tableId, transaction);
        const existingConfig = typeof existing.config === "object" && existing.config !== null && !Array.isArray(existing.config)
          ? existing.config as Record<string, unknown>
          : {};
        const config = this.configValidator.normalize({ ...(input.config ?? existingConfig), ...(input.aggregateSort ? { aggregateSort: input.aggregateSort } : {}) }, fields);
        const rawDefinition = {
          filterConjunction: config.filterConjunction,
          filters: input.filters ?? existing.filters.map((filter) => ({ fieldId: filter.fieldId, operator: filter.operator, ...(filter.value === null ? {} : { value: filter.value }) })),
          sorts: input.sorts ?? existing.sorts.map((sort) => ({ fieldId: sort.fieldId, direction: sort.direction })),
          groups: input.groups ?? existing.groups.map((group) => ({ fieldId: group.fieldId, direction: group.direction })),
        } satisfies Pick<QueryRecordsDto, "filterConjunction" | "filters" | "sorts" | "groups">;
        const definition = await this.queryService.validateDefinition(existing.tableId, rawDefinition, fields, user);
        await this.repository.update(viewId, {
          ...(input.name === undefined ? {} : { name: input.name }),
          config: config as unknown as Prisma.InputJsonObject,
        }, transaction);
        await this.repository.replaceDefinition(viewId, this.persistenceDefinition(definition), transaction);
        const saved = await this.requireViewEntity(viewId, transaction);
        await this.auditWriter.write({
          action: "UPDATE",
          actorUserId: context.actorUserId,
          beforeData: this.auditView(existing),
          afterData: this.auditView(saved),
          ipAddress: context.ipAddress,
          metadata: { entityType: "view", eventType: "VIEW_UPDATED", viewId, tableId: existing.tableId },
          tableId: existing.tableId,
        }, transaction);
        return this.toResponse(saved);
      });
    } catch (error: unknown) {
      if (hasPrismaCode(error, "P2002")) throw this.nameExists();
      throw error;
    }
  }

  async remove(viewId: string, user: AuthUserDto, context: AdminActionContext): Promise<{ success: true }> {
    await this.repository.transaction(async (transaction) => {
      const view = await this.requireViewEntity(viewId, transaction);
      await this.requireManage(user, view.tableId);
      const active = await this.repository.listActive(view.tableId, transaction);
      if (active.length <= 1) {
        throw new ApiException(HttpStatus.CONFLICT, "CANNOT_DELETE_LAST_VIEW", "每张数据表至少需要保留一个 View");
      }
      await this.repository.update(viewId, { deletedAt: new Date() }, transaction);
      await this.auditWriter.write({
        action: "DELETE",
        actorUserId: context.actorUserId,
        beforeData: this.auditView(view),
        afterData: { id: viewId, deleted: true },
        ipAddress: context.ipAddress,
        metadata: { entityType: "view", eventType: "VIEW_DELETED", viewId, tableId: view.tableId },
        tableId: view.tableId,
      }, transaction);
    });
    return { success: true };
  }

  async reorder(tableId: string, input: ReorderViewsDto, user: AuthUserDto, context: AdminActionContext): Promise<GridViewDto[]> {
    await this.requireTable(tableId);
    await this.requireManage(user, tableId);
    const reordered = await this.repository.transaction(async (transaction) => {
      const active = await this.repository.listActive(tableId, transaction);
      const activeIds = active.map((view) => view.id);
      const received = new Set(input.viewIds);
      if (received.size !== input.viewIds.length || received.size !== activeIds.length || input.viewIds.some((id) => !activeIds.includes(id))) {
        throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REORDER_PAYLOAD", "View 排序必须包含完整且不重复的 active View 集合");
      }
      await this.repository.updatePositions(input.viewIds, transaction);
      await this.auditWriter.write({
        action: "UPDATE",
        actorUserId: context.actorUserId,
        beforeData: { viewIds: activeIds },
        afterData: { viewIds: input.viewIds },
        ipAddress: context.ipAddress,
        metadata: { entityType: "view", eventType: "VIEWS_REORDERED", tableId, beforeOrder: activeIds, afterOrder: input.viewIds },
        tableId,
      }, transaction);
      return this.repository.listActive(tableId, transaction);
    });
    return this.toResponsesForUser(reordered, user);
  }

  private persistenceDefinition(definition: ValidatedQueryDefinition) {
    return {
      filters: definition.filters.map((filter) => ({ fieldId: filter.field.id, operator: filter.operator, ...(filter.value === undefined ? {} : { value: filter.value as Prisma.InputJsonValue }) })),
      sorts: definition.sorts.map((sort) => ({ fieldId: sort.field.id, direction: sort.direction })),
      groups: definition.groups.map((group) => ({ fieldId: group.field.id, direction: group.direction })),
    };
  }

  private personalResponse(userId: string, tableId: string, raw: Prisma.JsonValue, updatedAt: Date): PersonalViewDto {
    const definition = typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? raw as Record<string, Prisma.JsonValue>
      : {};
    return {
      tableId,
      userId,
      config: definition.config as unknown as ViewConfig,
      filters: Array.isArray(definition.filters) ? definition.filters as unknown as PersonalViewDto["filters"] : [],
      sorts: Array.isArray(definition.sorts) ? definition.sorts as unknown as PersonalViewDto["sorts"] : [],
      groups: Array.isArray(definition.groups) ? definition.groups as unknown as PersonalViewDto["groups"] : [],
      updatedAt: updatedAt.toISOString(),
    };
  }


  private async requireTable(tableId: string) {
    const table = await this.repository.findActiveTable(tableId);
    if (!table) throw new ApiException(HttpStatus.NOT_FOUND, "TABLE_NOT_FOUND", "数据表不存在或已删除");
    return table;
  }

  private async requireViewEntity(viewId: string, transaction?: Prisma.TransactionClient): Promise<ViewWithDefinition> {
    const view = await this.repository.findActive(viewId, transaction);
    if (!view) throw new ApiException(HttpStatus.NOT_FOUND, "VIEW_NOT_FOUND", "View 不存在或已删除");
    return view;
  }

  private async requireView(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissions.requireView(user.id, tableId);
  }

  private async requireManage(user: AuthUserDto, tableId: string): Promise<void> {
    if (!user.isAdmin) await this.permissions.requireManage(user.id, tableId);
  }

  private async toResponsesForUser(
    views: ViewWithDefinition[],
    user: AuthUserDto,
  ): Promise<GridViewDto[]> {
    if (views.length === 0 || user.isAdmin) {
      return views.map((view) => this.toResponse(view));
    }
    const tableIds = [...new Set(views.map((view) => view.tableId))];
    const deniedFieldIds = new Set<string>();
    for (const tableId of tableIds) {
      const fields = await this.recordsRepository.listActiveFields(tableId);
      await Promise.all(fields
        .filter((field) => field.fieldType === "relation")
        .map(async (field) => {
          const targetTableId = this.relations.config(field).targetTableId;
          if (!(await this.permissions.canViewTable(user.id, targetTableId))) {
            deniedFieldIds.add(field.id);
          }
        }));
    }
    return views.map((view) => this.toResponse(view, deniedFieldIds));
  }

  private toResponse(
    view: ViewWithDefinition,
    redactedRelationFieldIds: ReadonlySet<string> = new Set(),
  ): GridViewDto {
    const config = view.config as unknown as ViewConfig;
    return {
      id: view.id,
      tableId: view.tableId,
      name: view.name,
      type: "grid",
      position: view.position,
      config,
      filters: view.filters.map((filter) => ({
        id: filter.id,
        fieldId: filter.fieldId,
        operator: filter.operator as never,
        ...(filter.value === null || redactedRelationFieldIds.has(filter.fieldId)
          ? {}
          : { value: filter.value as JsonValue }),
        position: filter.position,
      })),
      sorts: view.sorts.map((sort) => ({ id: sort.id, fieldId: sort.fieldId, direction: sort.direction as "asc" | "desc", position: sort.position })),
      groups: view.groups.map((group) => ({ id: group.id, fieldId: group.fieldId, direction: group.direction as "asc" | "desc", position: group.position })),
      createdBy: view.createdById,
      createdAt: view.createdAt.toISOString(),
      updatedAt: view.updatedAt.toISOString(),
    };
  }

  private auditView(view: ViewWithDefinition) {
    return {
      id: view.id,
      name: view.name,
      config: view.config,
      filters: view.filters.map((filter) => ({ fieldId: filter.fieldId, operator: filter.operator, value: filter.value, position: filter.position })),
      sorts: view.sorts.map((sort) => ({ fieldId: sort.fieldId, direction: sort.direction, position: sort.position })),
      groups: view.groups.map((group) => ({ fieldId: group.fieldId, direction: group.direction, position: group.position })),
    };
  }

  private nameExists(): ApiException {
    return new ApiException(HttpStatus.CONFLICT, "VIEW_NAME_ALREADY_EXISTS", "View 名称已存在");
  }
}
