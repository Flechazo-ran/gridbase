"use client";

import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  PaperClipOutlined,
  PlusOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Alert, Button, List, Popconfirm, Tag, Typography } from "antd";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";

import { ApiClientError, attachmentsApi } from "../../../services/api-client";
import { attachmentValues, mergeAttachmentMutation } from "../attachments";

const MAX_ATTACHMENT_FILE_BYTES = 100 * 1024 * 1024;

interface AttachmentFieldPanelProps {
  field: FieldDefinition;
  mode: "create" | "detail";
  record: TableRecordDto | null;
  canEdit: boolean;
  onChange(record: TableRecordDto): void;
  onConflict(): void;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentFieldPanel(props: AttachmentFieldPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [dropActive, setDropActive] = useState(false);
  const values = attachmentValues(props.record?.data[props.field.id]);
  const sourceFieldId = typeof props.field.config.sourceFieldId === "string" ? props.field.config.sourceFieldId : props.field.id;
  const sourceRecordId = props.record
    ? sourceFieldId === props.field.id
      ? props.record.id
      : props.record.sourceContracts?.length === 1
        ? props.record.sourceContracts[0]!.recordId
        : null
    : null;
  const mutable = props.mode === "detail" && props.canEdit && sourceRecordId !== null && (!props.field.readonly || sourceFieldId !== props.field.id);
  const maxFiles = typeof props.field.config.maxFiles === "number" ? props.field.config.maxFiles : 10;

  if (props.mode === "create") {
    return <Typography.Text type="secondary">请先创建记录，创建后可上传附件</Typography.Text>;
  }

  const apply = (
    currentRecord: TableRecordDto,
    mutation: Awaited<ReturnType<typeof attachmentsApi.upload>>,
  ): TableRecordDto => {
    const normalized = sourceFieldId === props.field.id ? mutation : {
      ...mutation,
      attachments: { [props.field.id]: mutation.attachments[sourceFieldId] ?? [] },
    };
    const updated = mergeAttachmentMutation(currentRecord, normalized);
    props.onChange(updated);
    setError(undefined);
    return updated;
  };

  const fail = (requestError: unknown): void => {
    if (requestError instanceof ApiClientError && requestError.code === "RECORD_VERSION_CONFLICT") {
      props.onConflict();
    }
    setError(requestError instanceof Error ? requestError.message : "附件操作失败");
  };

  const upload = async (files: File[]): Promise<void> => {
    if (!props.record || !sourceRecordId || files.length === 0) return;
    const candidates = (props.field.config.multiple === true ? files : files.slice(0, 1))
      .slice(0, Math.max(0, maxFiles - values.length));
    if (candidates.length === 0) return;
    setBusy(true);
    const failures: string[] = [];
    let currentRecord = props.record;
    try {
      for (const file of candidates) {
        if (file.size === 0) {
          failures.push(`${file.name}: 不能上传空文件`);
          continue;
        }
        if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
          failures.push(`${file.name}: 文件超过 100 MB，无法上传`);
          continue;
        }
        try {
          currentRecord = apply(
            currentRecord,
            await attachmentsApi.upload(sourceRecordId, sourceFieldId, currentRecord.version, [file]),
          );
        } catch (requestError: unknown) {
          if (requestError instanceof ApiClientError && requestError.code === "RECORD_VERSION_CONFLICT") {
            props.onConflict();
            return;
          }
          failures.push(`${file.name}: ${requestError instanceof Error ? requestError.message : "附件操作失败"}`);
        }
      }
      if (failures.length > 0) setError(failures.join("\n"));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const receiveFiles = (files: File[]): void => {
    if (!mutable || busy) return;
    void upload(files);
  };

  const remove = async (attachmentId: string): Promise<void> => {
    if (!props.record || !sourceRecordId) return;
    setBusy(true);
    try {
      apply(props.record, await attachmentsApi.remove(sourceRecordId, sourceFieldId, attachmentId, props.record.version));
    } catch (requestError: unknown) {
      fail(requestError);
    } finally {
      setBusy(false);
    }
  };

  const reorder = async (index: number, direction: -1 | 1): Promise<void> => {
    if (!props.record || !sourceRecordId) return;
    const target = index + direction;
    if (target < 0 || target >= values.length) return;
    const ids = values.map((attachment) => attachment.id);
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    setBusy(true);
    try {
      apply(props.record, await attachmentsApi.reorder(sourceRecordId, sourceFieldId, props.record.version, ids));
    } catch (requestError: unknown) {
      fail(requestError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`attachment-field-panel${dropActive ? " is-drop-active" : ""}`}
      onDragEnter={(event: DragEvent<HTMLDivElement>) => {
        if (!mutable || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropActive(true);
      }}
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        if (!mutable || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget === event.target) setDropActive(false);
      }}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDropActive(false);
        receiveFiles(Array.from(event.dataTransfer.files));
      }}
      onPaste={(event: ClipboardEvent<HTMLDivElement>) => {
        const files = Array.from(event.clipboardData.files);
        if (files.length > 0) {
          event.preventDefault();
          receiveFiles(files);
        }
      }}
      tabIndex={mutable ? 0 : undefined}
    >
      {error ? <Alert showIcon type="error" message={error} closable onClose={() => setError(undefined)} /> : null}
      <div className="attachment-field-toolbar">
        <Typography.Text type="secondary">{values.length} / {maxFiles} 个文件</Typography.Text>
        {mutable ? <Typography.Text className="attachment-field-hint" type="secondary">支持点击、拖拽或粘贴上传</Typography.Text> : null}
        <input
          ref={inputRef}
          aria-label="选择附件文件"
          hidden
          type="file"
          multiple={props.field.config.multiple === true}
          onChange={(event) => void upload(Array.from(event.target.files ?? []))}
        />
        <Button
          icon={<PlusOutlined />}
          size="small"
          type="text"
          disabled={!mutable || busy || values.length >= maxFiles}
          loading={busy}
          onClick={() => inputRef.current?.click()}
        >
          上传附件
        </Button>
      </div>
      {!mutable && props.field.readonly ? <Tag>只读字段</Tag> : null}
      {values.length === 0 ? (
        <div className="attachment-field-empty"><PaperClipOutlined /><span>暂无附件</span></div>
      ) : (
        <List
          size="small"
          dataSource={values}
          renderItem={(attachment, index) => (
            <List.Item
              actions={[
                <Button key="download" type="text" icon={<DownloadOutlined />} disabled={!attachment.available} aria-label={`下载 ${attachment.name}`} onClick={() => void attachmentsApi.download(attachment.id).catch(fail)} />,
                ...(attachment.mimeType === "application/pdf" || attachment.mimeType.startsWith("image/")
                  ? [<Button key="preview" type="text" icon={<EyeOutlined />} disabled={!attachment.available} aria-label={`预览 ${attachment.name}`} onClick={() => attachmentsApi.preview(attachment.id)} />]
                  : []),
                <Button key="up" type="text" icon={<ArrowUpOutlined />} disabled={!mutable || busy || index === 0} aria-label={`上移 ${attachment.name}`} onClick={() => void reorder(index, -1)} />,
                <Button key="down" type="text" icon={<ArrowDownOutlined />} disabled={!mutable || busy || index === values.length - 1} aria-label={`下移 ${attachment.name}`} onClick={() => void reorder(index, 1)} />,
                <Popconfirm key="remove" title="移除此附件？" description="附件将逻辑删除，文件由后续回收站阶段处理。" disabled={!mutable || busy} onConfirm={() => remove(attachment.id)}>
                  <Button danger type="text" icon={<DeleteOutlined />} disabled={!mutable || busy} aria-label={`移除 ${attachment.name}`} />
                </Popconfirm>,
              ]}
            >
              <List.Item.Meta
                avatar={attachment.available ? <PaperClipOutlined /> : <WarningOutlined className="grid-attachment-missing" />}
                title={attachment.name}
                description={attachment.available ? `${sizeLabel(attachment.size)} · ${attachment.mimeType}` : "文件缺失"}
              />
            </List.Item>
          )}
        />
      )}
    </div>
  );
}
