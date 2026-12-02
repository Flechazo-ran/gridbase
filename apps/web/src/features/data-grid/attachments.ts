import type {
  AttachmentDto,
  AttachmentMutationResponse,
  JsonValue,
  TableRecordDto,
} from "@internal-multitable/shared";

export function attachmentValues(value: JsonValue | undefined): AttachmentDto[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const item = entry as Record<string, JsonValue>;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string" ||
      typeof item.size !== "number" ||
      typeof item.position !== "number" ||
      typeof item.createdAt !== "string" ||
      typeof item.available !== "boolean"
    ) return [];
    return [{
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      size: item.size,
      position: item.position,
      createdAt: item.createdAt,
      available: item.available,
    }];
  });
}

export function mergeAttachmentMutation(
  record: TableRecordDto,
  mutation: AttachmentMutationResponse,
): TableRecordDto {
  return {
    ...record,
    version: mutation.version,
    data: {
      ...record.data,
      ...mutation.attachments,
    } as TableRecordDto["data"],
  };
}
