"use client";

import { DeleteOutlined, ReloadOutlined, SaveOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Checkbox,
  DatePicker,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Typography,
} from "antd";
import {
  isBasicEditableFieldType,
  type FieldDefinition,
  type JsonValue,
  type RecordData,
  type RelationDisplayState,
  type TableRecordDto,
} from "@internal-multitable/shared";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { ApiClientError } from "../../../services/api-client";
import { renderCellValue } from "../renderers/cell-renderers";
import { useRelationPickerOptions, type RelationPickerOption } from "../editors/use-relation-picker-options";
import { AttachmentFieldPanel } from "./attachment-field-panel";

interface RecordDrawerProps {
  open: boolean;
  mode: "create" | "detail";
  record: TableRecordDto | null;
  fields: FieldDefinition[];
  canEdit: boolean;
  canEditAttachments?: boolean;
  canDelete: boolean;
  relationTargetAccess?: Record<string, boolean>;
  onClose(): void;
  onCreate(data: RecordData): Promise<TableRecordDto>;
  onUpdate(record: TableRecordDto, data: RecordData): Promise<TableRecordDto>;
  onDelete(record: TableRecordDto): Promise<void>;
  onReload(recordId: string): Promise<TableRecordDto>;
  onRecordChange?(record: TableRecordDto): void;
}

function initialValue(field: FieldDefinition, value: JsonValue | undefined): unknown {
  if (field.fieldType === "date" && typeof value === "string") {
    const parsed = dayjs(value);
    return parsed.isValid() ? parsed : null;
  }
  return value;
}

function RelationFormControl({
  field,
  disabled,
  relationDisplay,
  value,
  onChange,
}: {
  field: FieldDefinition;
  disabled: boolean;
  relationDisplay?: RelationDisplayState;
  value?: JsonValue;
  onChange?(value: JsonValue): void;
}): ReactNode {
  const historicalOptions = useMemo(
    () => (relationDisplay?.values ?? []).map((item) => ({
      label: `${item.isDeleted ? "已删除记录：" : ""}${item.label}`,
      value: item.recordId,
      disabled: item.isDeleted,
    })),
    [relationDisplay],
  );
  const { error, loading, onPopupScroll, onSearch, options } = useRelationPickerOptions(
    field.id,
    historicalOptions as RelationPickerOption[],
    !disabled,
  );
  const multiple = field.config.multiple === true;
  const selectValue = multiple
    ? Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
    : typeof value === "string" ? value : undefined;
  return <Select allowClear showSearch filterOption={false} loading={loading} disabled={disabled} mode={multiple ? "multiple" : undefined} value={selectValue} options={options} notFoundContent={error ? "加载关联记录失败" : "未找到关联记录"} onPopupScroll={onPopupScroll} onSearch={onSearch} onChange={(next) => onChange?.((next ?? (multiple ? [] : null)) as JsonValue)} placeholder={disabled ? "无权查看关联记录" : "搜索关联记录..."} />;
}

function formControl(
  field: FieldDefinition,
  relationTargetAccessible: boolean,
  relationDisplay?: RelationDisplayState,
): ReactNode {
  switch (field.fieldType) {
    case "text":
      return <Input />;
    case "long_text":
      return <Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }} />;
    case "number":
    case "currency":
      return (
        <InputNumber
          controls={false}
          precision={typeof field.config.precision === "number" ? field.config.precision : 0}
          style={{ width: "100%" }}
        />
      );
    case "date":
      return (
        <DatePicker
          showTime={field.config.includeTime === true}
          format={
            field.config.includeTime === true
              ? "YYYY-MM-DD HH:mm:ss"
              : String(field.config.format ?? "YYYY-MM-DD")
          }
          style={{ width: "100%" }}
        />
      );
    case "checkbox":
      return <Checkbox>启用</Checkbox>;
    case "single_select":
    case "multi_select":
      return (
        <Select
          allowClear
          mode={field.fieldType === "multi_select" ? "multiple" : undefined}
          options={field.options
            .filter((option) => !option.isDeleted)
            .map((option) => ({ label: option.label, value: option.id }))}
        />
      );
    case "relation":
      return <RelationFormControl field={field} disabled={!relationTargetAccessible} relationDisplay={relationDisplay} />;
    default:
      return <Typography.Text type="secondary">该字段类型将在后续阶段支持</Typography.Text>;
  }
}

function requiredRules(field: FieldDefinition) {
  if (!field.required) return undefined;
  if (field.fieldType === "text" || field.fieldType === "long_text") {
    return [{ required: true, whitespace: true, message: `请填写${field.name}` }];
  }
  if (field.fieldType === "number" || field.fieldType === "currency") {
    return [{
      validator: (_: unknown, value: unknown) =>
        value === null || value === undefined || value === ""
          ? Promise.reject(new Error(`请填写${field.name}`))
          : Promise.resolve(),
    }];
  }
  return [{ required: true, message: `请填写${field.name}` }];
}

function normalizeFormData(
  fields: FieldDefinition[],
  values: Record<string, unknown>,
  relationTargetAccess: Record<string, boolean> | undefined,
): RecordData {
  const data: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const field of fields) {
    if (field.fieldType === "attachment") continue;
    if (field.readonly || !isBasicEditableFieldType(field.fieldType)) continue;
    if (field.fieldType === "relation" && relationTargetAccess?.[field.id] === false) continue;
    const value = values[field.id];
    if (field.fieldType === "date" && dayjs.isDayjs(value)) {
      const date = value as Dayjs;
      data[field.id] = field.config.includeTime === true
        ? date.toISOString()
        : date.format("YYYY-MM-DD");
    } else if (value === undefined || value === "" || value === null) {
      data[field.id] = null;
    } else {
      data[field.id] = value as JsonValue;
    }
  }
  return data;
}

function contractAmountError(fields: FieldDefinition[], values: Record<string, unknown>): { fieldId: string; message: string } | null {
  const amount = fields.find((field) => field.name === "合同金额");
  const received = fields.find((field) => field.name === "累计到账金额");
  if (!amount || !received) return null;
  const contractAmount = values[amount.id];
  const receivedAmount = values[received.id];
  if (typeof contractAmount !== "number" || typeof receivedAmount !== "number") return null;
  return receivedAmount > contractAmount
    ? { fieldId: received.id, message: "累计到账金额不能超过合同金额" }
    : null;
}

export function RecordDrawer(props: RecordDrawerProps) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [currentRecord, setCurrentRecord] = useState<TableRecordDto | null>(props.record);
  const editable = props.mode === "create" || props.canEdit;

  useEffect(() => {
    setCurrentRecord(props.record);
    setConflict(false);
    setDeleteError(null);
    const source = props.record?.data ?? {};
    form.setFieldsValue(
      Object.fromEntries(
        props.fields.map((field) => [field.id, initialValue(field, source[field.id])]),
      ),
    );
  }, [form, props.fields, props.open, props.record]);

  const remove = async (): Promise<void> => {
    if (!currentRecord) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await props.onDelete(currentRecord);
      props.onClose();
    } catch (error: unknown) {
      setDeleteError(error instanceof Error ? error.message : "删除记录失败，请稍后重试。");
    } finally {
      setDeleting(false);
    }
  };

  const save = async (): Promise<void> => {
    try {
      const values = await form.validateFields();
      const amountError = contractAmountError(props.fields, values);
      if (amountError) {
        form.setFields([{ name: amountError.fieldId, errors: [amountError.message] }]);
        return;
      }
      setSaving(true);
      setConflict(false);
      const data = normalizeFormData(props.fields, values, props.relationTargetAccess);
      if (props.mode === "create") {
        await props.onCreate(data);
        props.onClose();
      } else if (currentRecord) {
        const updated = await props.onUpdate(currentRecord, data);
        setCurrentRecord(updated);
      }
    } catch (error: unknown) {
      if (error instanceof ApiClientError && error.code === "RECORD_VERSION_CONFLICT") {
        setConflict(true);
      } else if (error instanceof Error && !("errorFields" in error)) {
        form.setFields([{ name: props.fields[0]?.id ?? "", errors: [error.message] }]);
      }
    } finally {
      setSaving(false);
    }
  };

  const reload = async (): Promise<void> => {
    if (!currentRecord) return;
    const latest = await props.onReload(currentRecord.id);
    setCurrentRecord(latest);
    setConflict(false);
    form.setFieldsValue(
      Object.fromEntries(
        props.fields.map((field) => [field.id, initialValue(field, latest.data[field.id])]),
      ),
    );
  };

  return (
    <Drawer
      rootClassName="workspace-record-drawer"
      forceRender
      open={props.open}
      width={520}
      title={props.mode === "create" ? "新增记录" : "记录详情"}
      onClose={props.onClose}
      extra={
        <Space>
          {props.mode === "detail" && currentRecord && props.canDelete ? (
            <Popconfirm
              title="删除这条记录？"
              description="记录将被逻辑删除。"
              okButtonProps={{ danger: true }}
              onConfirm={remove}
            >
              <Button danger icon={<DeleteOutlined />} loading={deleting}>删除</Button>
            </Popconfirm>
          ) : null}
          {editable ? (
            <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={() => void save()}>
              保存
            </Button>
          ) : null}
        </Space>
      }
    >
      {deleteError ? (
        <Alert
          className="grid-error-alert"
          showIcon
          closable
          type="error"
          message="删除失败"
          description={deleteError}
          onClose={() => setDeleteError(null)}
        />
      ) : null}
      {conflict ? (
        <Alert
          showIcon
          type="warning"
          message="该记录已被其他用户修改，请加载最新数据后重新编辑。"
          action={<Button icon={<ReloadOutlined />} onClick={() => void reload()}>加载最新</Button>}
        />
      ) : null}
      <Form form={form} layout="vertical" className="record-drawer-form">
        {editable ? (
          <>
          {props.fields.map((field) =>
            field.fieldType === "attachment" ? (
              <Form.Item key={field.id} label={field.name}>
                <AttachmentFieldPanel
                  field={field}
                  mode={props.mode}
                  record={currentRecord}
                  canEdit={props.canEditAttachments ?? props.canEdit}
                  onChange={(next) => {
                    setCurrentRecord(next);
                    props.onRecordChange?.(next);
                  }}
                  onConflict={() => setConflict(true)}
                />
              </Form.Item>
            ) : field.readonly ||
            !isBasicEditableFieldType(field.fieldType) ||
            (field.fieldType === "relation" && props.relationTargetAccess?.[field.id] === false) ? (
              <Form.Item key={field.id} label={field.name}>
                <span className="record-field-disabled">
                  {props.mode === "create" && (field.fieldType === "formula" || field.fieldType === "lookup" || field.fieldType === "rollup")
                    ? <Typography.Text type="secondary">计算字段，保存后自动生成</Typography.Text>
                    : renderCellValue(
                        field,
                        currentRecord?.data[field.id],
                        currentRecord?.relationDisplay?.[field.id],
                        currentRecord?.formulaErrors?.[field.id],
                        currentRecord?.computedAccess?.[field.id],
                        currentRecord?.computedErrors?.[field.id],
                      )}
                </span>
              </Form.Item>
            ) : (
              <Form.Item
                key={field.id}
                name={field.id}
                label={field.name}
                required={field.required}
                valuePropName={field.fieldType === "checkbox" ? "checked" : "value"}
                rules={requiredRules(field)}
              >
                    {formControl(
                      field,
                      props.relationTargetAccess?.[field.id] !== false,
                      currentRecord?.relationDisplay?.[field.id],
                    )}
              </Form.Item>
            ),
          )}
          </>
        ) : (
          <Descriptions column={1} bordered size="small">
            {props.fields.map((field) => (
              <Descriptions.Item key={field.id} label={field.name}>
                {field.fieldType === "attachment" ? (
                  <AttachmentFieldPanel
                    field={field}
                    mode={props.mode}
                    record={currentRecord}
                    canEdit={props.canEditAttachments ?? props.canEdit}
                    onChange={(next) => {
                      setCurrentRecord(next);
                      props.onRecordChange?.(next);
                    }}
                    onConflict={() => setConflict(true)}
                  />
                ) : renderCellValue(field, currentRecord?.data[field.id], currentRecord?.relationDisplay?.[field.id], currentRecord?.formulaErrors?.[field.id], currentRecord?.computedAccess?.[field.id], currentRecord?.computedErrors?.[field.id])}
              </Descriptions.Item>
            ))}
          </Descriptions>
        )}
      </Form>
      {props.mode === "detail" && currentRecord ? (
        <Descriptions className="record-metadata" column={1} size="small">
          <Descriptions.Item label="Version">{currentRecord.version}</Descriptions.Item>
          <Descriptions.Item label="创建时间">{new Date(currentRecord.createdAt).toLocaleString("zh-CN")}</Descriptions.Item>
          <Descriptions.Item label="更新时间">{new Date(currentRecord.updatedAt).toLocaleString("zh-CN")}</Descriptions.Item>
        </Descriptions>
      ) : null}
    </Drawer>
  );
}
