import type {
  AuditListResponse,
  BasicEditableFieldType,
  BatchWriteRecordsRequest,
  BatchWriteRecordsResponse,
  CreateRecordRequest,
  FieldDefinition,
  FieldOptionDefinition,
  FormulaValidationRequest,
  FormulaValidationResponse,
  TableDefinition,
  TablePermission,
  RecordListResponse,
  RecordSummaryResponse,
  RecordQueryRequest,
  RecordQueryResponse,
  TableRecordDto,
  UpdateCellRequest,
  UpdateRecordRequest,
  ExportRequest,
  ImportCommitRequest,
  ImportSessionPreview,
  ImportValidateRequest,
  ImportValidationResult,
  AttachmentMutationResponse,
  AuditLogDetailDto,
  AuditQuery,
  TrashListResponse,
  TrashResourceType,
  PersonalViewDto,
} from "@internal-multitable/shared";
import type { RelationOptionDto } from "@internal-multitable/shared";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  mustChangePassword: boolean;
}

export type UserStatus = "active" | "disabled";

export interface ManagedUser {
  id: string;
  username: string;
  displayName: string;
  isAdmin: boolean;
  status: UserStatus;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserPermission {
  tableId: string;
  tableName: string;
  permission: TablePermission | null;
}

export interface PermissionMatrix {
  user: Pick<ManagedUser, "id" | "username" | "displayName" | "isAdmin">;
  implicitAdmin: boolean;
  permissions: UserPermission[];
}

export type ManagedTable = TableDefinition;
export type ManagedField = FieldDefinition;
export type ManagedFieldOption = FieldOptionDefinition;
export type ManagedView = import("@internal-multitable/shared").GridViewDto;

interface ApiErrorPayload {
  code?: unknown;
  details?: unknown;
  message?: unknown;
}

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function parseJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  return contentType.includes("application/json") ? response.json() : undefined;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body && !(typeof FormData !== "undefined" && init.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...init.headers,
    },
  });
  const payload = await parseJson(response);

  if (!response.ok) {
    const error = (payload ?? {}) as ApiErrorPayload;
    throw new ApiClientError(
      response.status,
      typeof error.code === "string" ? error.code : `HTTP_${response.status}`,
      typeof error.message === "string" ? error.message : "请求失败，请稍后重试",
      typeof error.details === "object" && error.details !== null
        ? (error.details as Record<string, unknown>)
        : {},
    );
  }

  return payload as T;
}

async function downloadRequest(path: string, input: ExportRequest): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`/api${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    const payload = await parseJson(response);
    const error = (payload ?? {}) as ApiErrorPayload;
    throw new ApiClientError(
      response.status,
      typeof error.code === "string" ? error.code : `HTTP_${response.status}`,
      typeof error.message === "string" ? error.message : "导出失败，请稍后重试",
      typeof error.details === "object" && error.details !== null ? error.details as Record<string, unknown> : {},
    );
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const fallback = disposition.match(/filename="([^"]+)"/i)?.[1] ?? "export";
  return { blob: await response.blob(), filename: encoded ? decodeURIComponent(encoded) : fallback };
}

async function downloadGetRequest(path: string): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`/api${path}`, { credentials: "include" });
  if (!response.ok) {
    const payload = await parseJson(response);
    const error = (payload ?? {}) as ApiErrorPayload;
    throw new ApiClientError(
      response.status,
      typeof error.code === "string" ? error.code : `HTTP_${response.status}`,
      typeof error.message === "string" ? error.message : "下载失败，请稍后重试",
      typeof error.details === "object" && error.details !== null ? error.details as Record<string, unknown> : {},
    );
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const fallback = disposition.match(/filename="([^"]+)"/i)?.[1] ?? "template.xlsx";
  return { blob: await response.blob(), filename: encoded ? decodeURIComponent(encoded) : fallback };
}

export const authApi = {
  login(username: string, password: string): Promise<AuthUser> {
    return apiRequest<AuthUser>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
  },

  me(): Promise<AuthUser> {
    return apiRequest<AuthUser>("/auth/me");
  },

  changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<AuthUser> {
    return apiRequest<AuthUser>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  async logout(): Promise<void> {
    await apiRequest<void>("/auth/logout", { method: "POST" });
  },
};

export const usersApi = {
  list(filters: { search?: string; status?: UserStatus } = {}): Promise<ManagedUser[]> {
    const parameters = new URLSearchParams();
    if (filters.search) {
      parameters.set("search", filters.search);
    }
    if (filters.status) {
      parameters.set("status", filters.status);
    }
    const query = parameters.size > 0 ? `?${parameters.toString()}` : "";
    return apiRequest<ManagedUser[]>(`/users${query}`);
  },

  create(input: {
    username: string;
    displayName: string;
  }): Promise<ManagedUser> {
    return apiRequest<ManagedUser>("/users", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  update(
    userId: string,
    input: { displayName?: string; status?: UserStatus },
  ): Promise<ManagedUser> {
    return apiRequest<ManagedUser>(`/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  resetPassword(userId: string): Promise<ManagedUser> {
    return apiRequest<ManagedUser>(`/users/${userId}/reset-password`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  async remove(userId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/users/${userId}`, {
      method: "DELETE",
    });
  },
};

export const permissionsApi = {
  get(userId: string): Promise<PermissionMatrix> {
    return apiRequest<PermissionMatrix>(`/users/${userId}/permissions`);
  },

  replace(
    userId: string,
    permissions: Array<{ tableId: string; permission: TablePermission }>,
  ): Promise<PermissionMatrix> {
    return apiRequest<PermissionMatrix>(`/users/${userId}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ permissions }),
    });
  },
};

export const tablesApi = {
  list(signal?: AbortSignal): Promise<ManagedTable[]> {
    return apiRequest<ManagedTable[]>("/tables", { signal });
  },

  get(tableId: string): Promise<ManagedTable> {
    return apiRequest<ManagedTable>(`/tables/${tableId}`);
  },

  getBySlug(slug: string, signal?: AbortSignal): Promise<ManagedTable> {
    return apiRequest<ManagedTable>(`/tables/by-slug/${encodeURIComponent(slug)}`, { signal });
  },

  create(input: { name: string; description?: string | null }): Promise<ManagedTable> {
    return apiRequest<ManagedTable>("/tables", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  update(
    tableId: string,
    input: { name?: string; description?: string | null },
  ): Promise<ManagedTable> {
    return apiRequest<ManagedTable>(`/tables/${tableId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  async remove(tableId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/tables/${tableId}`, {
      method: "DELETE",
    });
  },

  reorder(tableIds: string[]): Promise<ManagedTable[]> {
    return apiRequest<ManagedTable[]>("/tables/reorder", {
      method: "PATCH",
      body: JSON.stringify({ tableIds }),
    });
  },

  setPrimaryField(tableId: string, fieldId: string): Promise<ManagedTable> {
    return apiRequest<ManagedTable>(`/tables/${tableId}/primary-field`, {
      method: "PATCH",
      body: JSON.stringify({ fieldId }),
    });
  },
};

export interface FieldWriteInput {
  name?: string;
  fieldType?: BasicEditableFieldType;
  required?: boolean;
  readonly?: boolean;
  uniqueValue?: boolean;
  config?: Record<string, unknown>;
}

export const fieldsApi = {
  list(
    tableId: string,
    includeDeletedOptions = false,
    signal?: AbortSignal,
  ): Promise<ManagedField[]> {
    const query = includeDeletedOptions ? "?includeDeletedOptions=true" : "";
    return apiRequest<ManagedField[]>(`/tables/${tableId}/fields${query}`, { signal });
  },

  create(
    tableId: string,
    input: FieldWriteInput & { name: string; fieldType: BasicEditableFieldType },
  ): Promise<ManagedField> {
    return apiRequest<ManagedField>(`/tables/${tableId}/fields`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  update(fieldId: string, input: FieldWriteInput): Promise<ManagedField> {
    return apiRequest<ManagedField>(`/fields/${fieldId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  async remove(fieldId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/fields/${fieldId}`, {
      method: "DELETE",
    });
  },

  reorder(tableId: string, fieldIds: string[]): Promise<ManagedField[]> {
    return apiRequest<ManagedField[]>(`/tables/${tableId}/fields/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ fieldIds }),
    });
  },

  listOptions(fieldId: string): Promise<ManagedFieldOption[]> {
    return apiRequest<ManagedFieldOption[]>(`/fields/${fieldId}/options`);
  },

  createOption(
    fieldId: string,
    input: { label: string; color?: string | null },
  ): Promise<ManagedFieldOption> {
    return apiRequest<ManagedFieldOption>(`/fields/${fieldId}/options`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updateOption(
    optionId: string,
    input: { label?: string; color?: string | null },
  ): Promise<ManagedFieldOption> {
    return apiRequest<ManagedFieldOption>(`/field-options/${optionId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  async removeOption(optionId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/field-options/${optionId}`, {
      method: "DELETE",
    });
  },

  reorderOptions(fieldId: string, optionIds: string[]): Promise<ManagedFieldOption[]> {
    return apiRequest<ManagedFieldOption[]>(`/fields/${fieldId}/options/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ optionIds }),
    });
  },

  relationOptions(fieldId: string, input: { search?: string; limit?: number; offset?: number; includeRecordIds?: string[] } = {}, signal?: AbortSignal): Promise<{ items: RelationOptionDto[]; selectedItems: RelationOptionDto[]; total: number; limit: number; offset: number }> {
    const params = new URLSearchParams();
    if (input.search) params.set("search", input.search);
    for (const recordId of input.includeRecordIds ?? []) {
      params.append("includeRecordIds", recordId);
    }
    params.set("limit", String(input.limit ?? 50));
    params.set("offset", String(input.offset ?? 0));
    return apiRequest(`/fields/${fieldId}/relation-options?${params.toString()}`, { signal });
  },
};

async function attachmentDownloadRequest(attachmentId: string): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`/api/attachments/${encodeURIComponent(attachmentId)}/download`, {
    credentials: "include",
  });
  if (!response.ok) {
    const payload = await parseJson(response);
    const error = (payload ?? {}) as ApiErrorPayload;
    throw new ApiClientError(
      response.status,
      typeof error.code === "string" ? error.code : `HTTP_${response.status}`,
      typeof error.message === "string" ? error.message : "附件下载失败",
      typeof error.details === "object" && error.details !== null ? error.details as Record<string, unknown> : {},
    );
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const fallback = disposition.match(/filename="([^"]+)"/i)?.[1] ?? "attachment";
  return { blob: await response.blob(), filename: encoded ? decodeURIComponent(encoded) : fallback };
}

export const attachmentsApi = {
  upload(recordId: string, fieldId: string, version: number, files: File[]): Promise<AttachmentMutationResponse> {
    const body = new FormData();
    body.append("version", String(version));
    for (const file of files) body.append("files", file, file.name);
    return apiRequest<AttachmentMutationResponse>(`/records/${recordId}/fields/${fieldId}/attachments`, {
      method: "POST",
      body,
    });
  },

  remove(recordId: string, fieldId: string, attachmentId: string, version: number): Promise<AttachmentMutationResponse> {
    return apiRequest<AttachmentMutationResponse>(
      `/records/${recordId}/fields/${fieldId}/attachments/${attachmentId}?version=${encodeURIComponent(String(version))}`,
      { method: "DELETE" },
    );
  },

  reorder(recordId: string, fieldId: string, version: number, attachmentIds: string[]): Promise<AttachmentMutationResponse> {
    return apiRequest<AttachmentMutationResponse>(`/records/${recordId}/fields/${fieldId}/attachments/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ version, attachmentIds }),
    });
  },

  async download(attachmentId: string): Promise<void> {
    const result = await attachmentDownloadRequest(attachmentId);
    const url = URL.createObjectURL(result.blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      link.click();
    } finally {
      URL.revokeObjectURL(url);
    }
  },

  preview(attachmentId: string): void {
    window.open(`/api/attachments/${encodeURIComponent(attachmentId)}/preview`, "_blank", "noopener,noreferrer");
  },
};

export const formulasApi = {
  validate(tableId: string, input: FormulaValidationRequest): Promise<FormulaValidationResponse> {
    return apiRequest<FormulaValidationResponse>(`/tables/${tableId}/formulas/validate`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
};

export const recordsApi = {
  summary(tableId: string, signal?: AbortSignal): Promise<RecordSummaryResponse> {
    return apiRequest<RecordSummaryResponse>(`/tables/${tableId}/records/summary`, { signal });
  },

  list(
    tableId: string,
    input: { limit?: number; offset?: number; search?: string } = {},
    signal?: AbortSignal,
  ): Promise<RecordListResponse> {
    const parameters = new URLSearchParams();
    parameters.set("limit", String(input.limit ?? 200));
    parameters.set("offset", String(input.offset ?? 0));
    if (input.search?.trim()) parameters.set("search", input.search.trim());
    return apiRequest<RecordListResponse>(
      `/tables/${tableId}/records?${parameters.toString()}`,
      { signal },
    );
  },

  query(
    tableId: string,
    input: RecordQueryRequest,
    signal?: AbortSignal,
  ): Promise<RecordQueryResponse> {
    return apiRequest<RecordQueryResponse>(`/tables/${tableId}/records/query`, {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });
  },

  get(recordId: string, signal?: AbortSignal): Promise<TableRecordDto> {
    return apiRequest<TableRecordDto>(`/records/${recordId}`, { signal });
  },

  create(tableId: string, data: CreateRecordRequest["data"]): Promise<TableRecordDto> {
    return apiRequest<TableRecordDto>(`/tables/${tableId}/records`, {
      method: "POST",
      body: JSON.stringify({ data }),
    });
  },

  update(recordId: string, input: UpdateRecordRequest): Promise<TableRecordDto> {
    return apiRequest<TableRecordDto>(`/records/${recordId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  updateCell(
    recordId: string,
    fieldId: string,
    input: UpdateCellRequest,
  ): Promise<TableRecordDto> {
    return apiRequest<TableRecordDto>(`/records/${recordId}/cells/${fieldId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  updateDerivedCell(
    tableId: string,
    recordId: string,
    fieldId: string,
    input: UpdateCellRequest,
  ): Promise<TableRecordDto> {
    return apiRequest<TableRecordDto>(`/tables/${tableId}/derived-records/${recordId}/cells/${fieldId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  batchWrite(
    tableId: string,
    input: BatchWriteRecordsRequest,
  ): Promise<BatchWriteRecordsResponse> {
    return apiRequest<BatchWriteRecordsResponse>(`/tables/${tableId}/records/batch-write`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  batchDelete(
    tableId: string,
    records: Array<{ id: string; version: number }>,
  ): Promise<{ success: true; deletedCount: number }> {
    return apiRequest(`/tables/${tableId}/records/batch-delete`, {
      method: "POST",
      body: JSON.stringify({ records }),
    });
  },
};

export type ParticipantImportStatus = "NEW_PARTICIPANT" | "ALREADY_PARTICIPANT" | "DUPLICATE_INPUT";

export interface ParticipantImportStandard {
  standardId: string;
  standardName: string;
  standardCode: string | null;
  participantUnitCount: number;
  currentVersion: number;
  listStatus: "NOT_IMPORTED" | "IMPORTED";
  currentVersionImportedAt: string | null;
  currentVersionImportedBy: string | null;
}

export interface ParticipantImportItem {
  originalName: string;
  cleanedName: string;
  status: ParticipantImportStatus;
  originalOrder: number | null;
}

export interface ParticipantImportChanges {
  currentCount: number;
  nextCount: number;
  added: Array<{ name: string; order: number }>;
  removed: Array<{ name: string; previousOrder: number | null }>;
  reordered: Array<{ name: string; previousOrder: number; nextOrder: number }>;
  unchangedCount: number;
}

export interface ParticipantImportPreview {
  standard: ParticipantImportStandard;
  parsedCount: number;
  newParticipantCount: number;
  duplicateInputCount: number;
  alreadyParticipantCount: number;
  changes: ParticipantImportChanges;
  items: ParticipantImportItem[];
}

export interface ParticipantImportCommitResult {
  historyRecordId: string;
  standard: ParticipantImportStandard;
  parsedCount: number;
  participantNames: string[];
  newParticipantCount: number;
  addedParticipantCount: number;
  duplicateInputCount: number;
  alreadyParticipantCount: number;
  sourceType: "paste" | "word" | "excel" | "image";
  version: number;
  removedParticipantCount: number;
  changes: ParticipantImportChanges;
}

export interface StandardBusinessDetail {
  standard: { id: string; name: string; code: string | null; type: string | null; status: string | null; notes: string | null };
  list: { status: "NOT_IMPORTED" | "IMPORTED"; currentVersion: number; importedAt: string | null; importedBy: string | null };
  stats: { participantCount: number; exceptionCount: number; contractCount: number; contractAmount: number; receivedAmount: number; remainingAmount: number };
  participants: Array<{ participantKey: string; name: string; originalOrder: number | null; status: "已参编已签合同" | "已参编未签合同" }>;
  exceptions: Array<{ unitId: string; name: string; abbreviation: string | null; contracts: Array<{ id: string; signedDate: string | null; amount: number; received: number; remaining: number }> }>;
  canEdit: boolean;
}

export interface ParticipantSourceExtraction {
  source: "word" | "excel" | "image";
  rawText: string;
  confidence: number | null;
  needsReview: boolean;
  warnings: string[];
}

export const participantImportApi = {
  standard(standardId: string, signal?: AbortSignal): Promise<ParticipantImportStandard> {
    return apiRequest(`/business/participant-import/standards/${encodeURIComponent(standardId)}`, { signal });
  },

  preview(input: { standardId: string; rawText: string; sourceType?: "paste" | "word" | "excel" | "image" }, signal?: AbortSignal): Promise<ParticipantImportPreview> {
    return apiRequest("/business/participant-import/preview", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });
  },

  commit(input: {
    standardId: string;
    rawText: string;
    sourceType?: "paste" | "word" | "excel" | "image";
    expectedCurrentVersion: number;
  }): Promise<ParticipantImportCommitResult> {
    return apiRequest("/business/participant-import/commit", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  standardDetail(standardId: string, signal?: AbortSignal): Promise<StandardBusinessDetail> {
    return apiRequest(`/business/participant-import/standard-details/${encodeURIComponent(standardId)}`, { signal });
  },

  deleteStandardParticipant(standardId: string, participantKey: string, version: number): Promise<{ deleted: true; version: number }> {
    return apiRequest(`/business/participant-import/standard-details/${encodeURIComponent(standardId)}/participants/${encodeURIComponent(participantKey)}?version=${version}`, {
      method: "DELETE",
    });
  },

  deleteStandard(standardId: string, version: number): Promise<{ success: true; contractCount: number; importCount: number; versionCount: number }> {
    return apiRequest(`/business/participant-import/standard-details/${encodeURIComponent(standardId)}?version=${version}`, {
      method: "DELETE",
    });
  },

  extractSource(file: File): Promise<ParticipantSourceExtraction> {
    const form = new FormData();
    form.set("file", file);
    return apiRequest("/business/participant-import/sources/extract", { method: "POST", body: form });
  },
};

export const importExportApi = {
  template(tableId: string): Promise<{ blob: Blob; filename: string }> {
    return downloadGetRequest(`/tables/${tableId}/imports/template`);
  },
  preview(tableId: string, file: File, options: { encoding?: string; delimiter?: string; sheetName?: string } = {}): Promise<ImportSessionPreview> {
    const form = new FormData();
    form.set("file", file);
    if (options.encoding) form.set("encoding", options.encoding);
    if (options.delimiter) form.set("delimiter", options.delimiter);
    if (options.sheetName) form.set("sheetName", options.sheetName);
    return apiRequest<ImportSessionPreview>(`/tables/${tableId}/imports/preview`, { method: "POST", body: form });
  },

  validate(tableId: string, sessionId: string, input: ImportValidateRequest): Promise<ImportValidationResult> {
    return apiRequest<ImportValidationResult>(`/tables/${tableId}/imports/${sessionId}/validate`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  commit(tableId: string, sessionId: string, input: ImportCommitRequest): Promise<{ importSessionId: string; createdCount: number }> {
    return apiRequest(`/tables/${tableId}/imports/${sessionId}/commit`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async cancel(tableId: string, sessionId: string): Promise<void> {
    await apiRequest(`/tables/${tableId}/imports/${sessionId}`, { method: "DELETE" });
  },

  export(tableId: string, input: ExportRequest): Promise<{ blob: Blob; filename: string }> {
    return downloadRequest(`/tables/${tableId}/exports`, input);
  },
};

export const viewsApi = {
  list(tableId: string, signal?: AbortSignal): Promise<ManagedView[]> {
    return apiRequest<ManagedView[]>(`/tables/${tableId}/views`, { signal });
  },

  get(viewId: string): Promise<ManagedView> {
    return apiRequest<ManagedView>(`/views/${viewId}`);
  },

  personal(tableId: string, signal?: AbortSignal): Promise<PersonalViewDto | null> {
    return apiRequest<PersonalViewDto | null>(`/tables/${tableId}/personal-view`, { signal });
  },

  savePersonal(tableId: string, input: {
    config: import("@internal-multitable/shared").ViewConfig;
    filters: import("@internal-multitable/shared").ViewFilter[];
    sorts: import("@internal-multitable/shared").ViewSort[];
    groups: import("@internal-multitable/shared").ViewGroup[];
  }): Promise<PersonalViewDto> {
    return apiRequest<PersonalViewDto>(`/tables/${tableId}/personal-view`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  async resetPersonal(tableId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/tables/${tableId}/personal-view`, { method: "DELETE" });
  },

  create(tableId: string, input: {
    name: string;
    config?: import("@internal-multitable/shared").ViewConfig;
    filters?: import("@internal-multitable/shared").ViewFilter[];
    sorts?: import("@internal-multitable/shared").ViewSort[];
    groups?: import("@internal-multitable/shared").ViewGroup[];
  }): Promise<ManagedView> {
    return apiRequest<ManagedView>(`/tables/${tableId}/views`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  update(viewId: string, input: {
    name?: string;
    config?: import("@internal-multitable/shared").ViewConfig;
    filters?: import("@internal-multitable/shared").ViewFilter[];
    sorts?: import("@internal-multitable/shared").ViewSort[];
    groups?: import("@internal-multitable/shared").ViewGroup[];
  }): Promise<ManagedView> {
    return apiRequest<ManagedView>(`/views/${viewId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  },

  async remove(viewId: string): Promise<void> {
    await apiRequest<{ success: true }>(`/views/${viewId}`, { method: "DELETE" });
  },

  reorder(tableId: string, viewIds: string[]): Promise<ManagedView[]> {
    return apiRequest<ManagedView[]>(`/tables/${tableId}/views/reorder`, {
      method: "PATCH",
      body: JSON.stringify({ viewIds }),
    });
  },
};

export const trashApi = {
  list(input: { resourceType?: TrashResourceType; tableId?: string; search?: string; deletedFrom?: string; deletedTo?: string; page?: number; pageSize?: number } = {}): Promise<TrashListResponse> {
    const parameters = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== "") parameters.set(key, String(value));
    return apiRequest<TrashListResponse>(`/admin/trash${parameters.size ? `?${parameters.toString()}` : ""}`);
  },
  restore(resourceType: TrashResourceType, id: string, expectedRecordVersion?: number | string): Promise<Record<string, unknown>> {
    return apiRequest(`/admin/trash/${resourceType}/${id}/restore`, { method: "POST", body: JSON.stringify(expectedRecordVersion === undefined ? {} : { expectedRecordVersion: String(expectedRecordVersion) }) });
  },
  async purge(resourceType: TrashResourceType, id: string): Promise<void> {
    await apiRequest(`/admin/trash/${resourceType}/${id}/purge`, { method: "POST", body: JSON.stringify({ confirmation: "PERMANENT_DELETE" }) });
  },
};

export const auditApi = {
  list(input: AuditQuery = {}): Promise<AuditListResponse> {
    const parameters = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== "") parameters.set(key, String(value));
    return apiRequest(`/admin/audit-logs${parameters.size ? `?${parameters.toString()}` : ""}`);
  },
  detail(id: string): Promise<AuditLogDetailDto> { return apiRequest(`/admin/audit-logs/${id}`); },
};
