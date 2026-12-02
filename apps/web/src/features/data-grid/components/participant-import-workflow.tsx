"use client";

import { LoadingOutlined, UploadOutlined } from "@ant-design/icons";
import { Alert, Button, Input, Segmented, Select, Spin, Typography, Upload } from "antd";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  fieldsApi,
  participantImportApi,
  recordsApi,
  type ParticipantImportItem,
  type ParticipantImportPreview,
  type ParticipantImportStandard,
  type ParticipantImportStatus,
} from "../../../services/api-client";

interface StandardOption {
  value: string;
  label: string;
}

interface ParticipantImportWorkflowProps {
  standardTableId: string | null;
  enabled: boolean;
  commitEnabled: boolean;
  canCreateUnits?: boolean;
  onImported(): void | Promise<void>;
}

const statusPresentation: Record<ParticipantImportStatus, { label: string; className: string }> = {
  NEW_PARTICIPANT: { label: "新增参编单位", className: "new" },
  ALREADY_PARTICIPANT: { label: "已在参编名单", className: "skipped" },
  DUPLICATE_INPUT: { label: "输入重复", className: "skipped" },
};

function fieldByName(fields: FieldDefinition[], name: string): FieldDefinition | undefined {
  return fields.find((field) => field.name === name);
}

function recordText(record: TableRecordDto, field: FieldDefinition | undefined): string {
  if (!field) return "";
  if (field.fieldType === "relation") {
    return record.relationDisplay?.[field.id]?.values.map((value) => value.label).join("、") ?? "";
  }
  const value = record.data[field.id];
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function standardOption(record: TableRecordDto, fields: FieldDefinition[]): StandardOption {
  const standardName = recordText(record, fieldByName(fields, "标准名称")) || "未命名标准";
  return { value: record.id, label: standardName };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ParticipantImportWorkflow(props: ParticipantImportWorkflowProps) {
  const [sourceMode, setSourceMode] = useState<"paste" | "word" | "excel" | "image">("paste");
  const [extracting, setExtracting] = useState(false);
  const [extractionNotice, setExtractionNotice] = useState<string | null>(null);
  const [standardFields, setStandardFields] = useState<FieldDefinition[]>([]);
  const [standardOptions, setStandardOptions] = useState<StandardOption[]>([]);
  const [standardSearch, setStandardSearch] = useState("");
  const [standardsLoading, setStandardsLoading] = useState(false);
  const [selectedStandardId, setSelectedStandardId] = useState<string | null>(null);
  const [standard, setStandard] = useState<ParticipantImportStandard | null>(null);
  const [standardError, setStandardError] = useState<string | null>(null);
  const [rawText, setRawText] = useState("");
  const [preview, setPreview] = useState<ParticipantImportPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const selectedOptionRef = useRef<StandardOption | null>(null);

  useEffect(() => {
    if (!props.standardTableId || !props.enabled) {
      setStandardFields([]);
      setStandardOptions([]);
      return;
    }
    const controller = new AbortController();
    void fieldsApi.list(props.standardTableId, false, controller.signal)
      .then(setStandardFields)
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setStandardError(errorMessage(error, "标准字段加载失败"));
        }
      });
    return () => controller.abort();
  }, [props.enabled, props.standardTableId]);

  useEffect(() => {
    if (!props.standardTableId || standardFields.length === 0 || !props.enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setStandardsLoading(true);
      void recordsApi.list(
        props.standardTableId!,
        { search: standardSearch.trim() || undefined, limit: 50, offset: 0 },
        controller.signal,
      ).then((response) => {
        const incoming = response.items.map((record) => standardOption(record, standardFields));
        const selected = selectedOptionRef.current;
        setStandardOptions(selected && !incoming.some((option) => option.value === selected.value)
          ? [selected, ...incoming]
          : incoming);
      }).catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setStandardError(errorMessage(error, "标准列表加载失败"));
        }
      }).finally(() => {
        if (!controller.signal.aborted) setStandardsLoading(false);
      });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [props.enabled, props.standardTableId, standardFields, standardSearch]);

  useEffect(() => {
    setStandard(null);
    setStandardError(null);
    setPreview(null);
    setPreviewError(null);
    setCommitError(null);
    setSuccess(null);
    if (!selectedStandardId || !props.enabled) return;
    const controller = new AbortController();
    void participantImportApi.standard(selectedStandardId, controller.signal)
      .then(setStandard)
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setStandardError(errorMessage(error, "标准信息加载失败"));
        }
      });
    return () => controller.abort();
  }, [props.enabled, selectedStandardId]);

  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    setCommitError(null);
    if (!selectedStandardId || !rawText.trim() || !props.enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreviewLoading(true);
      void participantImportApi.preview({ standardId: selectedStandardId, rawText, sourceType: sourceMode }, controller.signal)
        .then((result) => {
          setPreview(result);
          setStandard(result.standard);
        })
        .catch((error: unknown) => {
          if (!(error instanceof DOMException && error.name === "AbortError")) {
            setPreviewError(errorMessage(error, "参编名单预览失败"));
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setPreviewLoading(false);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [props.enabled, rawText, selectedStandardId, sourceMode]);

  const reset = useCallback(() => {
    setSourceMode("paste");
    setExtractionNotice(null);
    setSelectedStandardId(null);
    selectedOptionRef.current = null;
    setStandardSearch("");
    setStandard(null);
    setRawText("");
    setPreview(null);
    setStandardError(null);
    setPreviewError(null);
    setCommitError(null);
    setSuccess(null);
  }, []);

  const extractSource = useCallback(async (file: File) => {
    setExtracting(true);
    setPreviewError(null);
    setExtractionNotice(null);
    try {
      const result = await participantImportApi.extractSource(file);
      setRawText(result.rawText);
      setExtractionNotice(result.source === "image"
        ? `OCR 已完成，置信度 ${result.confidence ?? 0}%${result.needsReview ? "，请人工核对识别文本" : ""}`
        : `已从${result.source === "word" ? " Word" : " Excel"}提取文本，请核对后预览`);
    } catch (error: unknown) {
      setPreviewError(errorMessage(error, "文件文本提取失败"));
    } finally {
      setExtracting(false);
    }
    return false;
  }, []);

  const commit = useCallback(async () => {
    if (!preview || !selectedStandardId || committing) return;
    setCommitting(true);
    setCommitError(null);
    setSuccess(null);
    try {
      const result = await participantImportApi.commit({
        standardId: selectedStandardId,
        rawText,
        sourceType: sourceMode,
        expectedCurrentVersion: preview.standard.currentVersion,
      });
      setSuccess(`完整名单 V${result.version} 已生效：共 ${result.participantNames.length} 个参编单位，新增 ${result.addedParticipantCount}，移出 ${result.removedParticipantCount}，批内重复 ${result.duplicateInputCount}`);
      setRawText("");
      setPreview(null);
      await props.onImported();
    } catch (error: unknown) {
      setCommitError(errorMessage(error, "参编名单导入失败，未写入任何数据"));
    } finally {
      setCommitting(false);
    }
  }, [committing, preview, props, rawText, selectedStandardId, sourceMode]);

  if (!props.enabled) {
    return (
      <div className="participant-import-workflow">
        <Alert
          showIcon
          type="warning"
          message="当前账号不能导入参编名单"
          description="需要参编名单导入表和标准库查看权限。"
        />
      </div>
    );
  }

  return (
    <section className="participant-import-workflow" aria-label="粘贴参编名单导入">
      <div className="participant-import-fields">
        <div className="participant-import-field participant-standard-field">
          <label htmlFor="participant-standard-picker">选择标准 <span aria-hidden="true">*</span></label>
          <Select
            id="participant-standard-picker"
            aria-label="选择标准"
            allowClear
            showSearch
            filterOption={false}
            loading={standardsLoading}
            value={selectedStandardId ?? undefined}
            options={standardOptions}
            placeholder="搜索标准名称或标准编号"
            notFoundContent={standardsLoading ? <Spin size="small" /> : "未找到标准"}
            onSearch={setStandardSearch}
            onClear={() => {
              selectedOptionRef.current = null;
              setSelectedStandardId(null);
            }}
            onChange={(value) => {
              selectedOptionRef.current = standardOptions.find((option) => option.value === value) ?? null;
              setSelectedStandardId(value ?? null);
            }}
          />
          {standard ? (
            <dl className="participant-standard-summary" aria-label="标准信息">
              <div><dt>标准名称</dt><dd>{standard.standardName}</dd></div>
              {standard.standardCode ? <div><dt>标准编号</dt><dd>{standard.standardCode}</dd></div> : null}
              <div><dt>当前参编单位数</dt><dd>{standard.participantUnitCount}</dd></div>
              <div><dt>名单状态</dt><dd>{standard.listStatus === "IMPORTED" ? `已导入 V${standard.currentVersion}` : "名单未导入"}</dd></div>
            </dl>
          ) : null}
        </div>
        <div className="participant-import-field participant-list-field">
          <label htmlFor="participant-list-textarea">参编单位名单 <span aria-hidden="true">*</span></label>
          <Segmented<"paste" | "word" | "excel" | "image">
            block
            value={sourceMode}
            options={[
              { label: "粘贴文本", value: "paste" },
              { label: "Word", value: "word" },
              { label: "Excel", value: "excel" },
              { label: "图片 OCR", value: "image" },
            ]}
            onChange={(value) => {
              setSourceMode(value);
              setExtractionNotice(null);
            }}
          />
          {sourceMode !== "paste" ? (
            <Upload
              accept={sourceMode === "word" ? ".docx" : sourceMode === "excel" ? ".xlsx" : ".png,.jpg,.jpeg,.webp"}
              maxCount={1}
              showUploadList={false}
              beforeUpload={(file) => { void extractSource(file); return false; }}
            >
              <Button icon={<UploadOutlined />} loading={extracting}>
                {sourceMode === "word" ? "选择 DOCX" : sourceMode === "excel" ? "选择 XLSX" : "选择图片"}
              </Button>
            </Upload>
          ) : null}
          <Input.TextArea
            id="participant-list-textarea"
            aria-label="参编单位名单"
            value={rawText}
            autoSize={{ minRows: 6, maxRows: 10 }}
            placeholder={sourceMode === "paste" ? "直接粘贴整段参编单位名单……" : "提取结果会显示在这里，请核对后继续……"}
            onChange={(event) => {
              setSuccess(null);
              setRawText(event.target.value);
            }}
          />
          {extractionNotice ? <Alert showIcon type={sourceMode === "image" ? "warning" : "info"} message={extractionNotice} /> : null}
          <Typography.Text type="secondary">
            可直接粘贴 Word、PDF、微信或其他来源中的整段参编单位名单。系统会自动识别单位名称。
          </Typography.Text>
        </div>
      </div>

      {standardError || previewError || commitError ? (
        <Alert showIcon type="error" message={standardError ?? previewError ?? commitError} />
      ) : null}
      {success ? <Alert showIcon type="success" message={success} /> : null}
      {preview && !props.commitEnabled ? <Alert showIcon type="warning" message="当前账号可以预览，但正式导入需要参编名单导入表和标准库编辑权限。" /> : null}

      {previewLoading ? (
        <div className="participant-preview-loading"><Spin indicator={<LoadingOutlined spin />} /> 正在识别单位……</div>
      ) : preview ? (
        <div className="participant-preview" aria-label="识别结果">
          <div className="participant-preview-heading">
            <Typography.Text strong>已识别 {preview.parsedCount} 个单位</Typography.Text>
            <div className="participant-preview-stats">
              <span>识别单位数 <strong>{preview.parsedCount}</strong></span>
              <span>新增参编单位 <strong>{preview.newParticipantCount}</strong></span>
              <span>重复 <strong>{preview.duplicateInputCount}</strong></span>
              <span>已在参编名单 <strong>{preview.alreadyParticipantCount}</strong></span>
            </div>
          </div>
          <div className="participant-result-table" role="table" aria-label="参编单位匹配结果">
            <div className="participant-result-header" role="row">
              <span role="columnheader">#</span>
              <span role="columnheader">单位名称</span>
              <span role="columnheader">状态</span>
            </div>
            <div className="participant-result-list" role="rowgroup">
              {preview.items.map((item, index) => (
                <ParticipantResultRow
                  key={`${item.cleanedName}:${index}`}
                  index={index}
                  item={item}
                />
              ))}
            </div>
          </div>
          <div className="participant-change-summary" aria-label="名单覆盖变化摘要">
            <Typography.Text strong>当前导入标准：{preview.standard.standardCode ? `${preview.standard.standardCode} ` : ""}{preview.standard.standardName}</Typography.Text>
            <div className="participant-preview-stats">
              <span>当前正式参编单位 <strong>{preview.changes.currentCount}</strong></span>
              <span>本次导入单位 <strong>{preview.changes.nextCount}</strong></span>
              <span>新增 <strong>{preview.changes.added.length}</strong></span>
              <span>移出 <strong>{preview.changes.removed.length}</strong></span>
              <span>顺序变化 <strong>{preview.changes.reordered.length}</strong></span>
              <span>未变化 <strong>{preview.changes.unchangedCount}</strong></span>
            </div>
            {preview.changes.added.length > 0 ? <div><strong>新增：</strong>{preview.changes.added.map((item) => `+ ${item.name}`).join("；")}</div> : null}
            {preview.changes.removed.length > 0 ? <div><strong>移出：</strong>{preview.changes.removed.map((item) => `- ${item.name}`).join("；")}</div> : null}
            {preview.changes.reordered.length > 0 ? <div><strong>顺序变化：</strong>{preview.changes.reordered.map((item) => `${item.name} ${item.previousOrder} → ${item.nextOrder}`).join("；")}</div> : null}
          </div>
        </div>
      ) : null}

      <div className="participant-import-actions">
        <Button onClick={reset}>取消</Button>
        <Button
          type="primary"
          loading={committing}
          disabled={!preview || previewLoading || !props.commitEnabled}
          onClick={() => void commit()}
        >
          {preview?.standard.currentVersion ? "覆盖当前参编名单" : "导入正式参编名单"}
        </Button>
      </div>
    </section>
  );
}

function ParticipantResultRow(props: {
  index: number;
  item: ParticipantImportItem;
}) {
  const presentation = statusPresentation[props.item.status];
  return (
    <div className="participant-result-row" role="row">
      <span className="participant-result-index" role="cell">{props.item.originalOrder ?? "—"}</span>
      <span className="participant-result-name" role="cell">{props.item.cleanedName}</span>
      <span className={`participant-result-status ${presentation.className}`} role="cell">{presentation.label}</span>
    </div>
  );
}
