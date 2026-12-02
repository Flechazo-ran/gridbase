import { createHash } from "node:crypto";

import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { JsonValue } from "@internal-multitable/shared";

import { ApiException } from "../../../common/api.exception";
import { PrismaService } from "../../../database/prisma.service";
import type { Prisma } from "../../../generated/prisma/client";
import type { AuthUserDto } from "../../auth/auth.types";
import { PermissionService } from "../../permissions/permissions.service";
import { RecordsService } from "../../records/records.service";
import type { AdminActionContext } from "../../users/users.service";
import type { BusinessConfigurationResolution } from "./business-config.service";
import { CustomerContractStandardConfigService } from "./business-config.service";
import type { ContractMatchCandidate } from "./contract-matcher";
import type { ParticipantCommitDto, ParticipantPreviewDto, ParticipantRematchDto } from "./dto/business.dto";
import { normalizeMatchText, parseParticipantList } from "./participant-parser";

interface ParticipantPreviewItem {
  name: string;
  order: number;
  existing: boolean;
  matchedContracts: ContractMatchCandidate[];
  matchedContractAmount: number;
}

export interface ParticipantPreviewResponse {
  normalizedStandardName: string;
  previewToken: string;
  participants: ParticipantPreviewItem[];
}

@Injectable()
export class CustomerContractStandardService {
  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(CustomerContractStandardConfigService)
    private readonly config: CustomerContractStandardConfigService,
    @Inject(PermissionService)
    private readonly permissions: PermissionService,
    @Inject(RecordsService)
    private readonly records: RecordsService,
  ) {}

  async status(user: AuthUserDto) {
    const status = await this.config.verify();
    if (!status.resolution || status.status !== "PASS") return { ...status, canUse: false, canApply: user.isAdmin };
    return {
      ...status,
      canUse: user.isAdmin || await this.hasWorkflowPermissions(user.id, status.resolution),
      canApply: user.isAdmin,
    };
  }

  async preview(input: ParticipantPreviewDto, user: AuthUserDto): Promise<ParticipantPreviewResponse> {
    const resolution = await this.config.requireVerified();
    await this.requireWorkflowPermissions(user, resolution);
    const parsed = parseParticipantList(input.standardName, input.rawParticipantsText);
    const [contracts, existingKeys] = await Promise.all([
      this.loadContracts(resolution),
      this.loadParticipantKeys(resolution),
    ]);
    const contractMap = this.contractMap(contracts);
    return {
      normalizedStandardName: parsed.normalizedStandardName,
      previewToken: this.previewToken(parsed.normalizedStandardName, parsed.participants.map((participant) => participant.name)),
      participants: parsed.participants.map((participant) => {
        const matchedContracts = contractMap.get(this.matchKey(participant.name, parsed.normalizedStandardName)) ?? [];
        return {
          ...participant,
          existing: existingKeys.has(this.matchKey(participant.name, parsed.normalizedStandardName)),
          matchedContracts,
          matchedContractAmount: matchedContracts.reduce((sum, contract) => sum + this.amount(contract.contractAmount), 0),
        };
      }),
    };
  }

  async commit(input: ParticipantCommitDto, user: AuthUserDto, context: AdminActionContext) {
    const resolution = await this.config.requireVerified();
    await this.requireWorkflowPermissions(user, resolution);
    const parsed = parseParticipantList(input.standardName, input.rawParticipantsText);
    const expectedToken = this.previewToken(parsed.normalizedStandardName, parsed.participants.map((participant) => participant.name));
    if (input.previewToken !== expectedToken) {
      throw new ApiException(HttpStatus.CONFLICT, "PARTICIPANT_BATCH_VALIDATION_FAILED", "预览内容已变化，请重新预览");
    }
    return this.prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT pg_advisory_xact_lock(${this.participantLockKey(resolution.participants.id, parsed.normalizedStandardName)}) IS NULL AS acquired`;
      const [contracts, existingKeys] = await Promise.all([
        this.loadContracts(resolution, transaction),
        this.loadParticipantKeys(resolution, transaction),
      ]);
      const existing = parsed.participants.filter((participant) => existingKeys.has(this.matchKey(participant.name, parsed.normalizedStandardName)));
      if (existing.length > 0) {
        throw new ApiException(HttpStatus.CONFLICT, "PARTICIPANT_ALREADY_EXISTS", "该标准下已有相同参编单位", { participants: existing.map((participant) => participant.name) });
      }
      const fields = resolution.participants.fields;
      const contractMap = this.contractMap(contracts);
      const creates = parsed.participants.map((participant) => ({
        clientId: `participant-${participant.order}`,
        data: {
          [fields.standardName!.id]: parsed.normalizedStandardName,
          [fields.participantUnit!.id]: participant.name,
          [fields.participantOrder!.id]: participant.order,
          [fields.relatedContracts!.id]: (contractMap.get(this.matchKey(participant.name, parsed.normalizedStandardName)) ?? []).map((contract) => contract.id),
        },
      }));
      const result = await this.records.batchWrite(resolution.participants.id, { creates, updates: [] }, user, context, transaction);
      return { createdCount: result.created.length, records: result.created };
    });
  }

  async rematch(input: ParticipantRematchDto, user: AuthUserDto, context: AdminActionContext) {
    const resolution = await this.config.requireVerified();
    await this.requireWorkflowPermissions(user, resolution);
    if ((!input.records || input.records.length === 0) && !input.standardName?.trim()) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_INPUT_INVALID", "请选择参编记录或填写标准名称");
    }
    const participantRecords = await this.loadRematchParticipants(input, resolution);
    const contractMap = this.contractMap(await this.loadContracts(resolution));
    const fields = resolution.participants.fields;
    const updates = participantRecords.map((record) => {
      const data = this.recordData(record.data);
      const standardName = this.stringValue(data[fields.standardName!.id]);
      const participantUnit = this.stringValue(data[fields.participantUnit!.id]);
      return {
        id: record.id,
        version: Number(record.version),
        data: {
          [fields.relatedContracts!.id]: (contractMap.get(this.matchKey(participantUnit, standardName)) ?? []).map((contract) => contract.id),
        },
      };
    });
    let updatedCount = 0;
    for (let offset = 0; offset < updates.length; offset += 500) {
      const result = await this.records.batchWrite(resolution.participants.id, { updates: updates.slice(offset, offset + 500), creates: [] }, user, context);
      updatedCount += result.updated.length;
    }
    return { updatedCount };
  }

  private async loadRematchParticipants(input: ParticipantRematchDto, resolution: BusinessConfigurationResolution) {
    const fields = resolution.participants.fields;
    const requested = new Map((input.records ?? []).map((record) => [record.id, record.version]));
    const records = await this.prisma.record.findMany({
      where: {
        tableId: resolution.participants.id,
        deletedAt: null,
        ...(requested.size > 0 ? { id: { in: [...requested.keys()] } } : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (requested.size > 0 && records.length !== requested.size) {
      throw new ApiException(HttpStatus.BAD_REQUEST, "PARTICIPANT_INPUT_INVALID", "重匹配包含不存在或已删除的参编记录");
    }
    for (const record of records) {
      const expected = requested.get(record.id);
      if (expected !== undefined && BigInt(expected) !== record.version) {
        throw new ApiException(HttpStatus.CONFLICT, "RECORD_VERSION_CONFLICT", "Record 已被其他用户修改", { recordId: record.id, expectedVersion: expected, actualVersion: Number(record.version) });
      }
    }
    const standardFilter = input.standardName ? normalizeMatchText(input.standardName) : null;
    return records.filter((record) => {
      if (!standardFilter) return true;
      const data = this.recordData(record.data);
      return normalizeMatchText(this.stringValue(data[fields.standardName!.id])) === standardFilter;
    });
  }

  private async loadContracts(resolution: BusinessConfigurationResolution, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<ContractMatchCandidate[]> {
    const fields = resolution.contracts.fields;
    const records = await client.record.findMany({ where: { tableId: resolution.contracts.id, deletedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return records.map((record) => {
      const data = this.recordData(record.data);
      return {
        id: record.id,
        customerUnit: this.stringValue(data[fields.customerUnit!.id]),
        standardName: this.stringValue(data[fields.standardName!.id]),
        signedDate: this.optionalString(data[fields.signedDate!.id]),
        contractAmount: this.numberLike(data[fields.contractAmount!.id]),
      };
    });
  }

  private async loadParticipantKeys(resolution: BusinessConfigurationResolution, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<Set<string>> {
    const fields = resolution.participants.fields;
    const records = await client.record.findMany({ where: { tableId: resolution.participants.id, deletedAt: null }, select: { data: true } });
    return new Set(records.map((record) => {
      const data = this.recordData(record.data);
      return this.matchKey(this.stringValue(data[fields.participantUnit!.id]), this.stringValue(data[fields.standardName!.id]));
    }));
  }

  private contractMap(contracts: ContractMatchCandidate[]): Map<string, ContractMatchCandidate[]> {
    const map = new Map<string, ContractMatchCandidate[]>();
    for (const contract of contracts) {
      const key = this.matchKey(contract.customerUnit, contract.standardName);
      map.set(key, [...(map.get(key) ?? []), contract]);
    }
    for (const values of map.values()) values.sort((left, right) => {
      const leftDate = left.signedDate ? Date.parse(String(left.signedDate)) : Number.POSITIVE_INFINITY;
      const rightDate = right.signedDate ? Date.parse(String(right.signedDate)) : Number.POSITIVE_INFINITY;
      return leftDate - rightDate || left.id.localeCompare(right.id);
    });
    return map;
  }

  private async requireWorkflowPermissions(user: AuthUserDto, resolution: BusinessConfigurationResolution): Promise<void> {
    if (user.isAdmin) return;
    await this.permissions.requireEdit(user.id, resolution.participants.id);
    await this.permissions.requireView(user.id, resolution.contracts.id);
  }

  private async hasWorkflowPermissions(userId: string, resolution: BusinessConfigurationResolution): Promise<boolean> {
    return (await this.permissions.canEditTable(userId, resolution.participants.id)) && (await this.permissions.canViewTable(userId, resolution.contracts.id));
  }

  private previewToken(standardName: string, participants: string[]): string {
    return createHash("sha256").update(JSON.stringify({ standardName, participants })).digest("hex");
  }

  private participantLockKey(tableId: string, standardName: string): bigint {
    return createHash("sha256").update(`${tableId}\u0000${normalizeMatchText(standardName)}`).digest().readBigInt64BE(0);
  }

  private matchKey(unit: string, standard: string): string { return `${normalizeMatchText(unit)}\u0000${normalizeMatchText(standard)}`; }
  private amount(value: number | string | null): number { const parsed = typeof value === "number" ? value : Number(value ?? 0); return Number.isFinite(parsed) ? parsed : 0; }
  private recordData(value: unknown): Record<string, JsonValue> { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, JsonValue> : {}; }
  private stringValue(value: JsonValue | undefined): string { return typeof value === "string" ? value : ""; }
  private optionalString(value: JsonValue | undefined): string | null { return typeof value === "string" ? value : null; }
  private numberLike(value: JsonValue | undefined): number | string | null { return typeof value === "number" || typeof value === "string" ? value : null; }
}
