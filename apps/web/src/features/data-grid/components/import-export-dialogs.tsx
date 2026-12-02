"use client";

import {
  CheckCircleOutlined,
  FileExcelOutlined,
  InboxOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Descriptions,
  InputNumber,
  Modal,
  Radio,
  Result,
  Select,
  Space,
  Steps,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type {
  ExportFormat,
  ExportScope,
  FieldDefinition,
  ImportColumnMapping,
  ImportDelimiter,
  ImportEncoding,
  ImportSessionPreview,
  ImportValidationResult,
  RecordQueryRequest,
} from "@internal-multitable/shared";
import { useEffect, useMemo, useRef, useState } from "react";

import { ApiClientError, importExportApi } from "../../../services/api-client";

const WRITABLE_TYPES = new Set([
  "text",
  "long_text",
  "number",
  "currency",
  "date",
  "checkbox",
  "single_select",
  "multi_select",
  "relation",
]);

interface ImportWizardProps {
  open: boolean;
  tableId: string;
  fields: FieldDefinition[];
  onClose(): void;
  onImported(): Promise<void>;
}

function writable(field: FieldDefinition): boolean {
  return !field.readonly && WRITABLE_TYPES.has(field.fieldType);
}

function exactSuggestions(
  preview: ImportSessionPreview,
  fields: FieldDefinition[],
  headerRow: number,
): Record<number, string> {
  const byName = new Map(fields.filter(writable).map((field) => [field.name.trim().toLowerCase(), field.id]));
  const used = new Set<string>();
  return Object.fromEntries((preview.previewRows[headerRow - 1] ?? []).flatMap((cell, sourceColumnIndex) => {
    const fieldId = byName.get(String(cell ?? "").trim().toLowerCase());
    if (!fieldId || used.has(fieldId)) return [];
    used.add(fieldId);
    return [[sourceColumnIndex, fieldId]];
  }));
}

export function ImportWizard(props: ImportWizardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportSessionPreview | null>(null);
  const [headerRow, setHeaderRow] = useState(1);
  const [encoding, setEncoding] = useState<ImportEncoding>("auto");
  const [delimiter, setDelimiter] = useState<ImportDelimiter>("auto");
  const [mappings, setMappings] = useState<Record<number, string>>({});
  const [validation, setValidation] = useState<ImportValidationResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState<number | null>(null);
  const [messageApi, contextHolder] = message.useMessage();
  const [modalApi, modalContext] = Modal.useModal();

  useEffect(() => {
    if (!props.open) {
      setFile(null);
      setPreview(null);
      setHeaderRow(1);
      setEncoding("auto");
      setDelimiter("auto");
      setMappings({});
      setValidation(null);
      setCompleted(null);
    }
  }, [props.open]);

  const sourceColumns = useMemo(() => {
    if (!preview) return [];
    const count = Math.max(0, ...preview.previewRows.map((row) => row.length));
    const headers = preview.previewRows[headerRow - 1] ?? [];
    return Array.from({ length: count }, (_, sourceColumnIndex) => ({
      sourceColumnIndex,
      header: String(headers[sourceColumnIndex] ?? ""),
      sample: preview.previewRows.slice(headerRow, headerRow + 3)
        .map((row) => String(row[sourceColumnIndex] ?? ""))
        .filter(Boolean)
        .join(" / "),
    }));
  }, [headerRow, preview]);
  const selectedTargets = useMemo(() => new Set(Object.values(mappings).filter(Boolean)), [mappings]);
  const ignoredHeaders = useMemo(() => {
    const blocked = new Set([
      ...props.fields.filter((field) => !writable(field)).map((field) => field.name.trim().toLowerCase()),
      "id", "createdat", "updatedat", "deletedat", "系统记录标识",
    ]);
    return sourceColumns.filter((column) => column.header.trim() && blocked.has(column.header.trim().toLowerCase())).map((column) => column.header);
  }, [props.fields, sourceColumns]);
  const unmatchedHeaders = useMemo(() => {
    const blocked = new Set(props.fields.filter((field) => !writable(field)).map((field) => field.name.trim().toLowerCase()));
    return sourceColumns
      .filter((column) => column.header.trim() && !mappings[column.sourceColumnIndex] && !blocked.has(column.header.trim().toLowerCase()))
      .map((column) => column.header);
  }, [mappings, props.fields, sourceColumns]);
  const requestMappings = useMemo<ImportColumnMapping[]>(() => Object.entries(mappings)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([sourceColumnIndex, targetFieldId]) => ({ sourceColumnIndex: Number(sourceColumnIndex), targetFieldId })), [mappings]);

  const previewFile = async (options: { sheetName?: string } = {}): Promise<void> => {
    if (!file) return;
    setBusy(true);
    try {
      if (preview) {
        await importExportApi.cancel(props.tableId, preview.importSessionId).catch(() => undefined);
        setPreview(null);
        setMappings({});
        setValidation(null);
      }
      const next = await importExportApi.preview(props.tableId, file, {
        encoding,
        delimiter,
        sheetName: options.sheetName,
      });
      const nextHeader = next.suggestedHeaderRow;
      setPreview(next);
      setHeaderRow(nextHeader);
      setEncoding(next.detectedEncoding ?? encoding);
      setDelimiter(next.detectedDelimiter ?? delimiter);
      setMappings(exactSuggestions(next, props.fields, nextHeader));
      setValidation(null);
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "文件解析失败");
    } finally {
      setBusy(false);
    }
  };

  const validate = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    try {
      const result = await importExportApi.validate(props.tableId, preview.importSessionId, {
        sheetName: preview.selectedSheet ?? undefined,
        headerRow,
        encoding,
        delimiter,
        mappings: requestMappings,
      });
      setValidation(result);
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "数据校验失败");
    } finally {
      setBusy(false);
    }
  };

  const commit = async (): Promise<void> => {
    if (!preview || !validation?.validationHash || !validation.canCommit) return;
    setBusy(true);
    try {
      const result = await importExportApi.commit(props.tableId, preview.importSessionId, {
        sheetName: preview.selectedSheet ?? undefined,
        headerRow,
        encoding,
        delimiter,
        mappings: requestMappings,
        validationHash: validation.validationHash,
      });
      setCompleted(result.createdCount);
      await props.onImported();
    } catch (error: unknown) {
      const suffix = error instanceof ApiClientError && ["IMPORT_VALIDATION_FAILED", "IMPORT_VALIDATION_STALE", "IMPORT_COMMIT_CONFLICT"].includes(error.code)
        ? " 本次导入未写入任何记录。"
        : "";
      void messageApi.error(`${error instanceof Error ? error.message : "导入失败"}${suffix}`);
    } finally {
      setBusy(false);
    }
  };

  const close = (): void => {
    if (preview && completed === null) {
      void importExportApi.cancel(props.tableId, preview.importSessionId).catch(() => undefined);
    }
    props.onClose();
  };

  const resetFile = async (): Promise<void> => {
    setBusy(true);
    try {
      if (preview) {
        await importExportApi.cancel(props.tableId, preview.importSessionId).catch(() => undefined);
      }
    } finally {
      setFile(null);
      setPreview(null);
      setHeaderRow(1);
      setEncoding("auto");
      setDelimiter("auto");
      setMappings({});
      setValidation(null);
      setBusy(false);
    }
  };

  const confirmCommit = (): void => {
    if (!validation?.canCommit) return;
    modalApi.confirm({
      title: `确认导入 ${validation.validRows} 条记录？`,
      content: "导入只会新增记录，不会更新已有记录。",
      okText: "确认导入",
      cancelText: "返回检查",
      onOk: commit,
    });
  };

  const currentStep = completed !== null ? 3 : validation ? 2 : preview ? 1 : 0;
  return (
    <Modal
      className="import-wizard-modal"
      width={980}
      title="导入记录"
      open={props.open}
      onCancel={close}
      destroyOnHidden
      footer={completed !== null ? (
        <Button type="primary" onClick={close}>完成</Button>
      ) : validation ? (
        <Space>
          <Button onClick={() => setValidation(null)}>返回映射</Button>
          <Button type="primary" loading={busy} disabled={!validation.canCommit} onClick={confirmCommit}>
            确认导入 {validation.validRows} 条
          </Button>
        </Space>
      ) : preview ? (
        <Space>
          <Button loading={busy} onClick={() => void resetFile()}>重新选择</Button>
          <Button type="primary" loading={busy} disabled={requestMappings.length === 0} onClick={() => void validate()}>
            校验数据
          </Button>
        </Space>
      ) : (
        <Button type="primary" loading={busy} disabled={!file} onClick={() => void previewFile()}>
          读取文件
        </Button>
      )}
    >
      {contextHolder}
      {modalContext}
      <Steps
        size="small"
        current={currentStep}
        items={[{ title: "文件" }, { title: "映射" }, { title: "校验" }, { title: "完成" }]}
      />
      {completed !== null ? (
        <Result status="success" title={`已导入 ${completed} 条记录`} />
      ) : validation ? (
        <div className="import-validation-panel">
          <Descriptions bordered size="small" column={5}>
            <Descriptions.Item label="数据行">{validation.dataRows}</Descriptions.Item>
            <Descriptions.Item label="空行">{validation.blankRows}</Descriptions.Item>
            <Descriptions.Item label="有效">{validation.validRows}</Descriptions.Item>
            <Descriptions.Item label="错误行">{validation.errorRows}</Descriptions.Item>
            <Descriptions.Item label="错误">{validation.errorCount}</Descriptions.Item>
          </Descriptions>
          {validation.canCommit ? (
            <Alert showIcon type="success" message="数据校验通过" />
          ) : (
            <Alert showIcon type="error" message="数据校验未通过" description={validation.errorsTruncated ? `仅展示前 200 条，共 ${validation.errorCount} 条错误。` : undefined} />
          )}
          <Table
            size="small"
            rowKey={(row) => `${row.rowNumber}:${row.sourceColumnIndex}:${row.code}`}
            pagination={{ pageSize: 8, hideOnSinglePage: true }}
            dataSource={validation.errors}
            columns={[
              { title: "行", dataIndex: "rowNumber", width: 72 },
              { title: "列", dataIndex: "header", width: 160, render: (value: string | null) => value || "-" },
              { title: "字段", dataIndex: "targetFieldName", width: 160, render: (value: string | null) => value || "-" },
              { title: "错误", dataIndex: "message" },
            ]}
          />
        </div>
      ) : preview ? (
        <div className="import-mapping-panel">
          <Space wrap>
            {preview.file.fileType === "xlsx" ? (
              <Select
                aria-label="工作表"
                style={{ width: 220 }}
                value={preview.selectedSheet}
                options={preview.sheets.map((sheet) => ({ label: `${sheet.name}${sheet.state === "visible" ? "" : "（隐藏）"}`, value: sheet.name }))}
                onChange={(sheetName) => void previewFile({ sheetName })}
              />
            ) : (
              <>
                <Select aria-label="CSV 编码" style={{ width: 150 }} value={encoding} options={[{ label: "UTF-8", value: "utf-8" }, { label: "GB18030", value: "gb18030" }]} onChange={(value) => setEncoding(value)} />
                <Select aria-label="CSV 分隔符" style={{ width: 150 }} value={delimiter} options={[{ label: "逗号", value: "comma" }, { label: "制表符", value: "tab" }, { label: "分号", value: "semicolon" }]} onChange={(value) => setDelimiter(value)} />
                <Button loading={busy} onClick={() => void previewFile()}>重新解析</Button>
              </>
            )}
            <Typography.Text>Header Row</Typography.Text>
            <InputNumber
              aria-label="Header Row"
              min={1}
              max={100}
              value={headerRow}
              onChange={(value) => {
                const next = value ?? 1;
                setHeaderRow(next);
                setMappings(exactSuggestions(preview, props.fields, next));
                setValidation(null);
              }}
            />
          </Space>
          {ignoredHeaders.length > 0 ? (
            <Typography.Paragraph type="warning" style={{ margin: "12px 0" }}>
              检测到不可导入字段：{ignoredHeaders.join("、")}。这些列将自动忽略，不会写入数据库。
            </Typography.Paragraph>
          ) : null}
          {unmatchedHeaders.length > 0 ? (
            <Typography.Paragraph type="secondary" style={{ margin: "12px 0" }}>
              无法自动匹配列：{unmatchedHeaders.join("、")}。请选择对应的目标字段；未匹配列不会导入。
            </Typography.Paragraph>
          ) : null}
          <Table
            size="small"
            rowKey="sourceColumnIndex"
            pagination={false}
            scroll={{ y: 360 }}
            dataSource={sourceColumns}
            columns={[
              { title: "来源列", dataIndex: "sourceColumnIndex", width: 90, render: (value: number) => value + 1 },
              { title: "Header", dataIndex: "header", width: 180, render: (value: string) => value || <Tag>空 Header</Tag> },
              { title: "预览值", dataIndex: "sample", ellipsis: true },
              {
                title: "目标字段",
                width: 280,
                render: (_value: unknown, row: { sourceColumnIndex: number }) => (
                  <Select
                    aria-label={`来源列 ${row.sourceColumnIndex + 1} 目标字段`}
                    allowClear
                    placeholder="忽略此列"
                    style={{ width: "100%" }}
                    value={mappings[row.sourceColumnIndex]}
                    options={props.fields.map((field) => ({
                      label: writable(field) ? field.name : `${field.name}（不可导入）`,
                      value: field.id,
                      disabled: !writable(field) || (selectedTargets.has(field.id) && mappings[row.sourceColumnIndex] !== field.id),
                    }))}
                    onChange={(targetFieldId) => {
                      setMappings((current) => ({ ...current, [row.sourceColumnIndex]: targetFieldId }));
                      setValidation(null);
                    }}
                  />
                ),
              },
            ]}
          />
        </div>
      ) : (
        <div className="import-file-panel">
          <input
            ref={inputRef}
            hidden
            type="file"
            accept=".xlsx,.csv"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              setPreview(null);
            }}
          />
          <Button size="large" icon={<InboxOutlined />} onClick={() => inputRef.current?.click()}>
            选择 XLSX 或 CSV
          </Button>
          {file ? (
            <Typography.Text><FileExcelOutlined /> {file.name} · {(file.size / 1024).toFixed(1)} KB</Typography.Text>
          ) : null}
        </div>
      )}
    </Modal>
  );
}

interface ExportDialogProps {
  open: boolean;
  tableId: string;
  total: number;
  currentViewId: string | null;
  query: Omit<RecordQueryRequest, "limit" | "offset">;
  visibleFields: FieldDefinition[];
  onClose(): void;
}

export function ExportDialog(props: ExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>("xlsx");
  const [scope, setScope] = useState<ExportScope>("current_view");
  const [busy, setBusy] = useState(false);
  const [messageApi, contextHolder] = message.useMessage();

  const submit = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await importExportApi.export(props.tableId, scope === "table" ? {
        format,
        scope,
      } : {
        format,
        scope,
        viewId: props.currentViewId ?? undefined,
        query: props.query,
        fieldIds: props.visibleFields.map((field) => field.id),
      });
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = result.filename;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void messageApi.success("导出文件已生成");
      props.onClose();
    } catch (error: unknown) {
      void messageApi.error(error instanceof Error ? error.message : "导出失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="导出记录"
      open={props.open}
      okText="导出"
      cancelText="取消"
      confirmLoading={busy}
      onCancel={props.onClose}
      onOk={() => void submit()}
    >
      {contextHolder}
      <Space direction="vertical" size="large" style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>格式</Typography.Text>
          <Radio.Group
            block
            optionType="button"
            buttonStyle="solid"
            value={format}
            options={[{ label: "Excel (.xlsx)", value: "xlsx" }, { label: "CSV (.csv)", value: "csv" }]}
            onChange={(event) => setFormat(event.target.value as ExportFormat)}
          />
        </div>
        <div>
          <Typography.Text strong>范围</Typography.Text>
          <Radio.Group
            block
            optionType="button"
            buttonStyle="solid"
            value={scope}
            options={[{ label: `当前视图（${props.total} 条）`, value: "current_view" }, { label: "全部记录", value: "table" }]}
            onChange={(event) => setScope(event.target.value as ExportScope)}
          />
        </div>
        {scope === "current_view" ? (
          <Alert showIcon type="info" icon={<CheckCircleOutlined />} message={`将按当前筛选、排序和 ${props.visibleFields.length} 个可见字段导出`} />
        ) : null}
      </Space>
    </Modal>
  );
}
