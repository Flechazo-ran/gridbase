"use client";

import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  StarFilled,
  StarOutlined,
  TagsOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  List,
  message,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  BASIC_EDITABLE_FIELD_TYPES,
  FORMULA_RESULT_TYPES,
  ROLLUP_AGGREGATIONS,
  isPrimaryFieldAllowedType,
  type BasicEditableFieldType,
  type FormulaFieldConfig,
  type FormulaResultType,
  type RollupAggregation,
} from "@internal-multitable/shared";

import { useAuth } from "../../../auth/auth-context";
import { AdminRoute } from "../../../components/admin-route";
import { AdminShell } from "../../../components/admin-shell";
import {
  ApiClientError,
  fieldsApi,
  formulasApi,
  tablesApi,
  type ManagedField,
  type ManagedFieldOption,
  type ManagedTable,
} from "../../../services/api-client";
import { businessTableDisplayName } from "../../../utils/business-names";

const FIELD_TYPE_LABELS: Record<BasicEditableFieldType, string> = {
  text: "单行文本",
  long_text: "多行文本",
  number: "数字",
  currency: "金额",
  date: "日期",
  checkbox: "复选框",
  single_select: "单选",
  multi_select: "多选",
  attachment: "附件",
  relation: "关联记录",
  formula: "公式",
  lookup: "查找引用",
  rollup: "汇总",
};

const FIELD_TYPE_OPTIONS = BASIC_EDITABLE_FIELD_TYPES.map((value) => ({
  value,
  label: FIELD_TYPE_LABELS[value],
}));

const OPTION_COLORS = [
  "red",
  "orange",
  "gold",
  "green",
  "cyan",
  "blue",
  "purple",
  "magenta",
] as const;

interface TableFormValues {
  name: string;
  description?: string;
}

interface FieldFormValues {
  name: string;
  fieldType: BasicEditableFieldType;
  required: boolean;
  readonly: boolean;
  uniqueValue: boolean;
  precision?: number;
  currency?: string;
  includeTime?: boolean;
  dateFormat?: string;
  targetTableId?: string;
  multiple?: boolean;
  expression?: string;
  formulaResultType?: FormulaResultType;
  relationFieldId?: string;
  targetFieldId?: string;
  aggregation?: RollupAggregation;
  maxFiles?: number;
}

interface OptionFormValues {
  label: string;
  color?: string;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}

function fieldConfigSummary(field: ManagedField): string {
  if (field.fieldType === "number") {
    return `${String(field.config.precision ?? 0)} 位小数`;
  }
  if (field.fieldType === "currency") {
    return `${String(field.config.currency ?? "CNY")} · ${String(field.config.precision ?? 2)} 位小数`;
  }
  if (field.fieldType === "date") {
    return `${String(field.config.format ?? "YYYY-MM-DD")}${field.config.includeTime ? " · 含时间" : ""}`;
  }
  if (field.fieldType === "single_select" || field.fieldType === "multi_select") {
    return `${field.options.length} 个选项`;
  }
  if (field.fieldType === "attachment") {
    return `${field.config.multiple ? "多文件" : "单文件"} · 最多 ${String(field.config.maxFiles ?? (field.config.multiple ? 10 : 1))} 个`;
  }
  if (field.fieldType === "formula") {
    const labels: Record<FormulaResultType, string> = { text: "文本", number: "数字", currency: "金额", date: "日期", checkbox: "复选框" };
    const resultType = FORMULA_RESULT_TYPES.includes(field.config.resultType as FormulaResultType)
      ? field.config.resultType as FormulaResultType
      : "text";
    const expression = typeof field.config.expression === "string" ? field.config.expression : "";
    return `公式 · ${labels[resultType]}${expression ? ` · ${expression.slice(0, 48)}` : ""}`;
  }
  if (field.fieldType === "lookup") {
    return `查找引用 · ${field.computedMeta?.targetFieldName ?? "目标字段"}`;
  }
  if (field.fieldType === "rollup") {
    return `汇总 · ${String(field.computedMeta?.aggregation ?? field.config.aggregation ?? "-")}${field.computedMeta?.targetFieldName ? ` · ${field.computedMeta.targetFieldName}` : ""}`;
  }
  return "-";
}

function buildFieldConfig(values: FieldFormValues): Record<string, unknown> {
  switch (values.fieldType) {
    case "number":
      return { precision: values.precision ?? 0 };
    case "currency":
      return {
        currency: (values.currency ?? "CNY").toUpperCase(),
        precision: values.precision ?? 2,
      };
    case "date":
      return {
        includeTime: values.includeTime ?? false,
        format: values.dateFormat ?? "YYYY-MM-DD",
      };
    case "relation":
      return { targetTableId: values.targetTableId, multiple: values.multiple ?? false };
    case "attachment": {
      const multiple = values.multiple ?? true;
      return { multiple, maxFiles: multiple ? values.maxFiles ?? 10 : 1 };
    }
    case "formula": {
      const resultType = values.formulaResultType ?? "text";
      return {
        expression: values.expression ?? "",
        resultType,
        ...(resultType === "number" ? { precision: values.precision ?? 0 } : {}),
        ...(resultType === "currency" ? { currency: (values.currency ?? "CNY").toUpperCase(), precision: values.precision ?? 2 } : {}),
        ...(resultType === "date" ? { includeTime: values.includeTime ?? false, format: values.dateFormat ?? "YYYY-MM-DD" } : {}),
      };
    }
    case "lookup":
      return { relationFieldId: values.relationFieldId, targetFieldId: values.targetFieldId };
    case "rollup":
      return {
        relationFieldId: values.relationFieldId,
        aggregation: values.aggregation ?? "count",
        ...((values.aggregation ?? "count") === "count" ? {} : { targetFieldId: values.targetFieldId }),
      };
    default:
      return {};
  }
}

export default function TablesAdminPage() {
  const { user: currentUser } = useAuth();
  const [tables, setTables] = useState<ManagedTable[]>([]);
  const [selectedTableId, setSelectedTableId] = useState<string>();
  const [fields, setFields] = useState<ManagedField[]>([]);
  const [loadingTables, setLoadingTables] = useState(true);
  const [loadingFields, setLoadingFields] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<ManagedTable | null>(null);
  const [fieldModalOpen, setFieldModalOpen] = useState(false);
  const [editingField, setEditingField] = useState<ManagedField | null>(null);
  const [computedTargetFields, setComputedTargetFields] = useState<ManagedField[]>([]);
  const [fieldFormType, setFieldFormType] =
    useState<BasicEditableFieldType>("text");
  const [optionsField, setOptionsField] = useState<ManagedField | null>(null);
  const [options, setOptions] = useState<ManagedFieldOption[]>([]);
  const [editingOption, setEditingOption] = useState<ManagedFieldOption | null>(null);
  const [messageApi, messageContext] = message.useMessage();
  const [modalApi, modalContext] = Modal.useModal();
  const [fieldForm] = Form.useForm<FieldFormValues>();
  const watchedFormulaResultType = Form.useWatch("formulaResultType", fieldForm) ?? "text";
  const watchedRelationFieldId = Form.useWatch("relationFieldId", fieldForm);
  const watchedAggregation = Form.useWatch("aggregation", fieldForm) ?? "count";
  const watchedMultiple = Form.useWatch("multiple", fieldForm) ?? false;

  const selectedTable = useMemo(
    () => tables.find((table) => table.id === selectedTableId) ?? null,
    [selectedTableId, tables],
  );
  const computedTargetOptions = useMemo(() => computedTargetFields
    .filter((field) => {
      const resultType = field.fieldType === "formula" ? field.config.resultType : field.fieldType;
      if (fieldFormType === "lookup" || watchedAggregation === "count_non_empty") {
        return ["text", "long_text", "number", "currency", "date", "checkbox", "single_select"].includes(String(resultType));
      }
      if (watchedAggregation === "sum" || watchedAggregation === "average") {
        return resultType === "number" || resultType === "currency";
      }
      if (watchedAggregation === "min" || watchedAggregation === "max") {
        return resultType === "number" || resultType === "currency" || resultType === "date";
      }
      return false;
    })
    .map((field) => ({ value: field.id, label: `${field.name} · ${FIELD_TYPE_LABELS[field.fieldType as BasicEditableFieldType] ?? field.fieldType}` })),
  [computedTargetFields, fieldFormType, watchedAggregation]);
  const fieldFormInitialValues = useMemo<FieldFormValues>(() => {
    if (!editingField) {
      return {
        name: "",
        fieldType: "text",
        required: false,
        readonly: false,
        uniqueValue: false,
        precision: 0,
        currency: "CNY",
        includeTime: false,
        dateFormat: "YYYY-MM-DD",
        multiple: false,
        expression: "",
        formulaResultType: "text",
        aggregation: "count",
        maxFiles: 10,
      };
    }

    return {
      name: editingField.name,
      fieldType: editingField.fieldType as BasicEditableFieldType,
      required: editingField.required,
      readonly: editingField.readonly,
      uniqueValue: editingField.uniqueValue,
      precision:
        typeof editingField.config.precision === "number"
          ? editingField.config.precision
          : editingField.fieldType === "currency"
            ? 2
            : 0,
      currency:
        typeof editingField.config.currency === "string"
          ? editingField.config.currency
          : "CNY",
      includeTime:
        typeof editingField.config.includeTime === "boolean"
          ? editingField.config.includeTime
          : false,
      dateFormat:
        typeof editingField.config.format === "string"
          ? editingField.config.format
          : "YYYY-MM-DD",
      targetTableId: typeof editingField.config.targetTableId === "string" ? editingField.config.targetTableId : undefined,
      multiple: editingField.config.multiple === true,
      maxFiles: typeof editingField.config.maxFiles === "number" ? editingField.config.maxFiles : 10,
      expression: typeof editingField.config.expression === "string" ? editingField.config.expression : "",
      formulaResultType: FORMULA_RESULT_TYPES.includes(editingField.config.resultType as FormulaResultType)
        ? editingField.config.resultType as FormulaResultType
        : "text",
      relationFieldId: typeof editingField.config.relationFieldId === "string" ? editingField.config.relationFieldId : undefined,
      targetFieldId: typeof editingField.config.targetFieldId === "string" ? editingField.config.targetFieldId : undefined,
      aggregation: ROLLUP_AGGREGATIONS.includes(editingField.config.aggregation as RollupAggregation)
        ? editingField.config.aggregation as RollupAggregation
        : "count",
    };
  }, [editingField]);

  useEffect(() => {
    if (!fieldModalOpen) return;
    // Form fields mount with the Modal. Hydrate after they have registered.
    const timeoutId = window.setTimeout(() => {
      fieldForm.setFieldsValue(fieldFormInitialValues);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [fieldForm, fieldFormInitialValues, fieldModalOpen]);

  useEffect(() => {
    if (!fieldModalOpen || (fieldFormType !== "lookup" && fieldFormType !== "rollup") || !watchedRelationFieldId) {
      setComputedTargetFields([]);
      return;
    }
    const relation = fields.find((field) => field.id === watchedRelationFieldId && field.fieldType === "relation");
    const targetTableId = relation && typeof relation.config.targetTableId === "string" ? relation.config.targetTableId : undefined;
    if (!targetTableId) {
      setComputedTargetFields([]);
      return;
    }
    const controller = new AbortController();
    void fieldsApi.list(targetTableId, true, controller.signal)
      .then(setComputedTargetFields)
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) messageApi.error(errorMessage(error, "目标字段加载失败"));
      });
    return () => controller.abort();
  }, [fieldFormType, fieldModalOpen, fields, messageApi, watchedRelationFieldId]);

  const loadTables = useCallback(
    async (preferredId?: string): Promise<void> => {
      setLoadingTables(true);
      try {
        const result = await tablesApi.list();
        setTables(result);
        setSelectedTableId((current) => {
          const candidate = preferredId ?? current;
          return result.some((table) => table.id === candidate)
            ? candidate
            : result[0]?.id;
        });
      } catch (error: unknown) {
        messageApi.error(errorMessage(error, "数据表列表加载失败"));
      } finally {
        setLoadingTables(false);
      }
    },
    [messageApi],
  );

  const loadFields = useCallback(
    async (tableId: string): Promise<void> => {
      setLoadingFields(true);
      try {
        setFields(await fieldsApi.list(tableId));
      } catch (error: unknown) {
        setFields([]);
        messageApi.error(errorMessage(error, "字段列表加载失败"));
      } finally {
        setLoadingFields(false);
      }
    },
    [messageApi],
  );

  useEffect(() => {
    if (currentUser?.isAdmin) {
      void loadTables();
    }
  }, [currentUser, loadTables]);

  useEffect(() => {
    if (selectedTableId) void loadFields(selectedTableId);
    else setFields([]);
  }, [loadFields, selectedTableId]);

  const openCreateTable = (): void => {
    setEditingTable(null);
    setTableModalOpen(true);
  };

  const openEditTable = (table: ManagedTable): void => {
    setEditingTable(table);
    setTableModalOpen(true);
  };

  const saveTable = async (values: TableFormValues): Promise<void> => {
    setSubmitting(true);
    try {
      const saved = editingTable
        ? await tablesApi.update(editingTable.id, {
            name: values.name,
            description: values.description?.trim() || null,
          })
        : await tablesApi.create({
            name: values.name,
            description: values.description?.trim() || null,
          });
      messageApi.success(editingTable ? "数据表已更新" : "数据表已创建");
      setTableModalOpen(false);
      await loadTables(saved.id);
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "数据表保存失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const moveTable = async (tableId: string, direction: -1 | 1): Promise<void> => {
    const index = tables.findIndex((table) => table.id === tableId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= tables.length) return;
    const next = [...tables];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try {
      setTables(await tablesApi.reorder(next.map((table) => table.id)));
      messageApi.success("数据表顺序已更新");
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "数据表排序失败"));
    }
  };

  const removeTable = (table: ManagedTable): void => {
    modalApi.confirm({
      title: "删除数据表",
      content: "删除后数据表将进入逻辑删除状态，后续由回收站功能提供恢复。",
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      async onOk() {
        try {
          await tablesApi.remove(table.id);
          messageApi.success("数据表已删除");
          await loadTables();
        } catch (error: unknown) {
          messageApi.error(errorMessage(error, "数据表删除失败"));
          throw error;
        }
      },
    });
  };

  const openCreateField = (): void => {
    setEditingField(null);
    setFieldFormType("text");
    setFieldModalOpen(true);
  };

  const openEditField = (field: ManagedField): void => {
    setEditingField(field);
    setFieldFormType(field.fieldType as BasicEditableFieldType);
    setFieldModalOpen(true);
  };

  const saveField = async (values: FieldFormValues): Promise<void> => {
    if (!selectedTableId) return;
    setSubmitting(true);
    try {
      const input = {
        name: values.name,
        fieldType: values.fieldType,
        required: ["attachment", "formula", "lookup", "rollup"].includes(values.fieldType) ? false : values.required ?? false,
        readonly: ["formula", "lookup", "rollup"].includes(values.fieldType) ? true : values.readonly ?? false,
        uniqueValue: ["attachment", "formula", "lookup", "rollup"].includes(values.fieldType) ? false : values.uniqueValue ?? false,
        config: buildFieldConfig(values),
      };
      if (editingField) {
        await fieldsApi.update(editingField.id, input);
      } else {
        await fieldsApi.create(selectedTableId, {
          ...input,
          fieldType: values.fieldType,
        });
      }
      messageApi.success(editingField ? "字段已更新" : "字段已创建");
      setFieldModalOpen(false);
      await Promise.all([loadFields(selectedTableId), loadTables(selectedTableId)]);
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "字段保存失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const validateFormula = async (): Promise<void> => {
    if (!selectedTableId) return;
    try {
      const values = await fieldForm.validateFields(["expression", "formulaResultType", "precision", "currency", "includeTime", "dateFormat"]);
      const result = await formulasApi.validate(selectedTableId, {
        ...(editingField?.fieldType === "formula" ? { fieldId: editingField.id } : {}),
        config: buildFieldConfig({ ...fieldForm.getFieldsValue(), ...values, fieldType: "formula" } as FieldFormValues) as unknown as FormulaFieldConfig,
      });
      messageApi.success(`公式有效，引用 ${result.dependencies.length} 个字段`);
    } catch (error: unknown) {
      if (error instanceof ApiClientError) messageApi.error(error.message);
    }
  };

  const moveField = async (fieldId: string, direction: -1 | 1): Promise<void> => {
    if (!selectedTableId) return;
    const index = fields.findIndex((field) => field.id === fieldId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= fields.length) return;
    const next = [...fields];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try {
      setFields(
        await fieldsApi.reorder(
          selectedTableId,
          next.map((field) => field.id),
        ),
      );
      messageApi.success("字段顺序已更新");
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "字段排序失败"));
    }
  };

  const setPrimaryField = async (field: ManagedField): Promise<void> => {
    if (!selectedTableId) return;
    try {
      await tablesApi.setPrimaryField(selectedTableId, field.id);
      messageApi.success("主字段已更新");
      await Promise.all([loadTables(selectedTableId), loadFields(selectedTableId)]);
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "主字段更新失败"));
    }
  };

  const removeField = (field: ManagedField): void => {
    if (!selectedTableId) return;
    modalApi.confirm({
      title: "删除字段",
      content: `确认删除字段“${field.name}”？该字段将进入逻辑删除状态。`,
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      async onOk() {
        try {
          await fieldsApi.remove(field.id);
          messageApi.success("字段已删除");
          await Promise.all([
            loadFields(selectedTableId),
            loadTables(selectedTableId),
          ]);
        } catch (error: unknown) {
          messageApi.error(errorMessage(error, "字段删除失败"));
          throw error;
        }
      },
    });
  };

  const loadOptions = async (field: ManagedField): Promise<void> => {
    try {
      setOptions(await fieldsApi.listOptions(field.id));
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "字段选项加载失败"));
    }
  };

  const openOptions = async (field: ManagedField): Promise<void> => {
    setOptionsField(field);
    setEditingOption(null);
    await loadOptions(field);
  };

  const saveOption = async (values: OptionFormValues): Promise<void> => {
    if (!optionsField) return;
    setSubmitting(true);
    try {
      if (editingOption) {
        await fieldsApi.updateOption(editingOption.id, {
          label: values.label,
          color: values.color ?? null,
        });
      } else {
        await fieldsApi.createOption(optionsField.id, {
          label: values.label,
          color: values.color ?? null,
        });
      }
      messageApi.success(editingOption ? "选项已更新" : "选项已创建");
      setEditingOption(null);
      await Promise.all([
        loadOptions(optionsField),
        selectedTableId ? loadFields(selectedTableId) : Promise.resolve(),
      ]);
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "选项保存失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const moveOption = async (
    optionId: string,
    direction: -1 | 1,
  ): Promise<void> => {
    if (!optionsField) return;
    const index = options.findIndex((option) => option.id === optionId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= options.length) return;
    const next = [...options];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try {
      setOptions(
        await fieldsApi.reorderOptions(
          optionsField.id,
          next.map((option) => option.id),
        ),
      );
      messageApi.success("选项顺序已更新");
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "选项排序失败"));
    }
  };

  const removeOption = (option: ManagedFieldOption): void => {
    if (!optionsField) return;
    modalApi.confirm({
      title: "删除选项",
      content: `确认删除选项“${option.label}”？`,
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      async onOk() {
        try {
          await fieldsApi.removeOption(option.id);
          messageApi.success("选项已删除");
          await Promise.all([
            loadOptions(optionsField),
            selectedTableId ? loadFields(selectedTableId) : Promise.resolve(),
          ]);
        } catch (error: unknown) {
          messageApi.error(errorMessage(error, "选项删除失败"));
          throw error;
        }
      },
    });
  };

  const fieldColumns: ColumnsType<ManagedField> = [
      {
        title: "字段",
        dataIndex: "name",
        key: "name",
        width: 190,
        fixed: "left",
        render: (value: string, field) => (
          <Space size={6}>
            <Typography.Text strong>{value}</Typography.Text>
            {field.isPrimary ? (
              <Tag color="green" icon={<StarFilled />}>
                主字段
              </Tag>
            ) : null}
          </Space>
        ),
      },
      {
        title: "类型",
        dataIndex: "fieldType",
        key: "fieldType",
        width: 110,
        render: (value: BasicEditableFieldType) => FIELD_TYPE_LABELS[value] ?? value,
      },
      {
        title: "约束",
        key: "flags",
        width: 190,
        render: (_, field) => (
          <Space size={[4, 4]} wrap>
            {field.required ? <Tag>必填</Tag> : null}
            {field.readonly ? <Tag>只读</Tag> : null}
            {field.uniqueValue ? <Tag>唯一值</Tag> : null}
            {!field.required && !field.readonly && !field.uniqueValue ? "-" : null}
          </Space>
        ),
      },
      {
        title: "配置",
        key: "config",
        width: 170,
        render: (_, field) => fieldConfigSummary(field),
      },
      {
        title: "排序",
        key: "order",
        width: 94,
        render: (_, field, index) => (
          <Space size={2}>
            <Tooltip title="上移">
              <Button
                aria-label={`上移字段 ${field.name}`}
                disabled={index === 0}
                icon={<ArrowUpOutlined />}
                size="small"
                type="text"
                onClick={() => void moveField(field.id, -1)}
              />
            </Tooltip>
            <Tooltip title="下移">
              <Button
                aria-label={`下移字段 ${field.name}`}
                disabled={index === fields.length - 1}
                icon={<ArrowDownOutlined />}
                size="small"
                type="text"
                onClick={() => void moveField(field.id, 1)}
              />
            </Tooltip>
          </Space>
        ),
      },
      {
        title: "操作",
        key: "actions",
        fixed: "right",
        width: 190,
        render: (_, field) => (
          <Space size={2}>
            {(field.fieldType === "single_select" ||
              field.fieldType === "multi_select") && (
              <Tooltip title="管理选项">
                <Button
                  aria-label={`管理 ${field.name} 选项`}
                  icon={<TagsOutlined />}
                  size="small"
                  type="text"
                  onClick={() => void openOptions(field)}
                />
              </Tooltip>
            )}
            {!field.isPrimary && isPrimaryFieldAllowedType(field.fieldType) ? (
              <Tooltip title="设为主字段">
                <Button
                  aria-label={`设 ${field.name} 为主字段`}
                  icon={<StarOutlined />}
                  size="small"
                  type="text"
                  onClick={() => void setPrimaryField(field)}
                />
              </Tooltip>
            ) : null}
            <Tooltip title="编辑字段">
              <Button
                aria-label={`编辑字段 ${field.name}`}
                icon={<EditOutlined />}
                size="small"
                type="text"
                onClick={() => openEditField(field)}
              />
            </Tooltip>
            <Tooltip title={field.isPrimary ? "请先设置其他主字段" : "删除字段"}>
              <Button
                danger
                aria-label={`删除字段 ${field.name}`}
                disabled={field.isPrimary}
                icon={<DeleteOutlined />}
                size="small"
                type="text"
                onClick={() => removeField(field)}
              />
            </Tooltip>
          </Space>
        ),
      },
    ];

  const optionColumns: ColumnsType<ManagedFieldOption> = [
      {
        title: "选项",
        dataIndex: "label",
        key: "label",
        render: (label: string, option) =>
          option.color ? <Tag color={option.color}>{label}</Tag> : label,
      },
      {
        title: "排序",
        key: "order",
        width: 90,
        render: (_, option, index) => (
          <Space size={2}>
            <Button
              aria-label={`上移选项 ${option.label}`}
              disabled={index === 0}
              icon={<ArrowUpOutlined />}
              size="small"
              type="text"
              onClick={() => void moveOption(option.id, -1)}
            />
            <Button
              aria-label={`下移选项 ${option.label}`}
              disabled={index === options.length - 1}
              icon={<ArrowDownOutlined />}
              size="small"
              type="text"
              onClick={() => void moveOption(option.id, 1)}
            />
          </Space>
        ),
      },
      {
        title: "操作",
        key: "actions",
        width: 90,
        render: (_, option) => (
          <Space size={2}>
            <Button
              aria-label={`编辑选项 ${option.label}`}
              icon={<EditOutlined />}
              size="small"
              type="text"
              onClick={() => {
                setEditingOption(option);
              }}
            />
            <Button
              danger
              aria-label={`删除选项 ${option.label}`}
              icon={<DeleteOutlined />}
              size="small"
              type="text"
              onClick={() => removeOption(option)}
            />
          </Space>
        ),
      },
    ];

  return (
    <AdminRoute>
      {messageContext}
      {modalContext}
      <AdminShell
        title="数据表管理"
        description="配置数据表、主字段与基础字段结构"
        actions={
          <Button icon={<PlusOutlined />} type="primary" onClick={openCreateTable}>
            新增数据表
          </Button>
        }
      >
        <div className="schema-workbench">
          <aside className="schema-table-rail" aria-label="数据表列表">
            <div className="schema-pane-heading">
              <div>
                <Typography.Text strong>数据表</Typography.Text>
                <Typography.Text type="secondary">{tables.length} 张</Typography.Text>
              </div>
            </div>
            <List<ManagedTable>
              dataSource={tables}
              loading={loadingTables}
              locale={{ emptyText: "当前暂无数据表" }}
              renderItem={(table, index) => (
                <List.Item
                  className={`schema-table-item${selectedTableId === table.id ? " selected" : ""}`}
                  onClick={() => setSelectedTableId(table.id)}
                >
                  <div
                    className="schema-table-select"
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        setSelectedTableId(table.id);
                      }
                    }}
                  >
                    <div className="schema-table-name-line">
                      <Typography.Text strong>{businessTableDisplayName(table.name)}</Typography.Text>
                      <Tag>{table.fieldCount} 字段</Tag>
                    </div>
                    <Typography.Paragraph ellipsis={{ rows: 1 }} type="secondary">
                      {table.description || "暂无描述"}
                    </Typography.Paragraph>
                    <div className="schema-table-meta">
                      <span>主字段：{table.primaryField.name}</span>
                      <span>{formatDate(table.updatedAt)}</span>
                    </div>
                  </div>
                  <div className="schema-table-actions">
                    <Tooltip title="编辑数据表">
                      <Button
                        aria-label={`编辑数据表 ${businessTableDisplayName(table.name)}`}
                        icon={<EditOutlined />}
                        size="small"
                        type="text"
                        onClick={(event) => {
                          event.stopPropagation();
                          openEditTable(table);
                        }}
                      />
                    </Tooltip>
                    <Button
                      aria-label={`上移数据表 ${businessTableDisplayName(table.name)}`}
                      disabled={index === 0}
                      icon={<ArrowUpOutlined />}
                      size="small"
                      type="text"
                      onClick={(event) => {
                        event.stopPropagation();
                        void moveTable(table.id, -1);
                      }}
                    />
                    <Button
                      aria-label={`下移数据表 ${businessTableDisplayName(table.name)}`}
                      disabled={index === tables.length - 1}
                      icon={<ArrowDownOutlined />}
                      size="small"
                      type="text"
                      onClick={(event) => {
                        event.stopPropagation();
                        void moveTable(table.id, 1);
                      }}
                    />
                    <Tooltip title="删除数据表">
                      <Button
                        danger
                        aria-label={`删除数据表 ${businessTableDisplayName(table.name)}`}
                        icon={<DeleteOutlined />}
                        size="small"
                        type="text"
                        onClick={(event) => {
                          event.stopPropagation();
                          removeTable(table);
                        }}
                      />
                    </Tooltip>
                  </div>
                </List.Item>
              )}
            />
          </aside>

          <section className="schema-field-pane" aria-label="字段管理">
            {selectedTable ? (
              <>
                <div className="schema-pane-heading schema-field-heading">
                  <div>
                    <Typography.Title level={2}>{selectedTable.name}</Typography.Title>
                    <Typography.Text type="secondary">
                      主字段由标记决定，不随字段排序自动改变
                    </Typography.Text>
                  </div>
                  <Button icon={<PlusOutlined />} onClick={openCreateField}>
                    新增字段
                  </Button>
                </div>
                <Table<ManagedField>
                  columns={fieldColumns}
                  dataSource={fields}
                  loading={loadingFields}
                  pagination={false}
                  rowKey="id"
                  scroll={{ x: 960 }}
                />
              </>
            ) : (
              <Empty description="创建或选择数据表后配置字段" />
            )}
          </section>
        </div>

        <Modal
          destroyOnHidden
          footer={null}
          open={tableModalOpen}
          title={editingTable ? "编辑数据表" : "新增数据表"}
          onCancel={() => setTableModalOpen(false)}
        >
          {!editingTable ? (
            <Alert
              className="admin-modal-alert"
              type="info"
              showIcon
              message="创建后系统将自动生成主字段“名称”。"
            />
          ) : null}
          <Form<TableFormValues>
            clearOnDestroy
            initialValues={
              editingTable
                ? {
                    name: editingTable.name,
                    description: editingTable.description ?? undefined,
                  }
                : { name: "", description: undefined }
            }
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void saveTable(values)}
          >
            <Form.Item
              label="表名称"
              name="name"
              rules={[
                { required: true, message: "请输入表名称" },
                { max: 120, message: "表名称不能超过 120 个字符" },
              ]}
            >
              <Input maxLength={120} />
            </Form.Item>
            <Form.Item label="描述" name="description">
              <Input.TextArea maxLength={500} rows={3} showCount />
            </Form.Item>
            <div className="admin-modal-actions">
              <Button onClick={() => setTableModalOpen(false)}>取消</Button>
              <Button htmlType="submit" loading={submitting} type="primary">
                {editingTable ? "保存更改" : "创建数据表"}
              </Button>
            </div>
          </Form>
        </Modal>

        {fieldModalOpen ? <Modal
          footer={null}
          open
          title={editingField ? "编辑字段" : "新增字段"}
          width={560}
          onCancel={() => setFieldModalOpen(false)}
        >
          <Form<FieldFormValues>
            form={fieldForm}
            clearOnDestroy
            initialValues={fieldFormInitialValues}
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void saveField(values)}
          >
            <div className="schema-form-grid">
              <Form.Item
                label="字段名称"
                name="name"
                rules={[
                  { required: true, message: "请输入字段名称" },
                  { max: 120, message: "字段名称不能超过 120 个字符" },
                ]}
              >
                <Input maxLength={120} />
              </Form.Item>
              <Form.Item label="字段类型" name="fieldType" rules={[{ required: true }]}>
                <Select
                  aria-label="字段类型"
                  virtual={false}
                  onChange={(value: BasicEditableFieldType) => {
                    setFieldFormType(value);
                    if (value === "formula" || value === "lookup" || value === "rollup") {
                      fieldForm.setFieldsValue({ required: false, readonly: true, uniqueValue: false, formulaResultType: "text" });
                    }
                    if (value === "attachment") {
                      fieldForm.setFieldsValue({ required: false, uniqueValue: false, multiple: true, maxFiles: 10 });
                    }
                    if (value === "lookup" || value === "rollup") {
                      fieldForm.setFieldsValue({ relationFieldId: undefined, targetFieldId: undefined, aggregation: "count" });
                    }
                  }}
                  options={FIELD_TYPE_OPTIONS}
                />
              </Form.Item>
            </div>

            {fieldFormType === "number" ? (
              <Form.Item
                label="小数位数"
                name="precision"
                rules={[{ type: "number", min: 0, max: 10 }]}
              >
                <InputNumber min={0} max={10} precision={0} />
              </Form.Item>
            ) : null}
            {fieldFormType === "currency" ? (
              <div className="schema-form-grid">
                <Form.Item
                  label="货币代码"
                  name="currency"
                  rules={[
                    { required: true },
                    { pattern: /^[A-Za-z]{3}$/, message: "请输入三个字母的货币代码" },
                  ]}
                >
                  <Input maxLength={3} />
                </Form.Item>
                <Form.Item
                  label="小数位数"
                  name="precision"
                  rules={[{ type: "number", min: 0, max: 6 }]}
                >
                  <InputNumber min={0} max={6} precision={0} />
                </Form.Item>
              </div>
            ) : null}
            {fieldFormType === "date" ? (
              <div className="schema-form-grid">
                <Form.Item label="日期格式" name="dateFormat">
                  <Select
                    options={[
                      { value: "YYYY-MM-DD", label: "YYYY-MM-DD" },
                      { value: "YYYY/MM/DD", label: "YYYY/MM/DD" },
                    ]}
                  />
                </Form.Item>
                <Form.Item label="包含时间" name="includeTime" valuePropName="checked">
                  <Switch />
                </Form.Item>
              </div>
            ) : null}
            {fieldFormType === "relation" ? (
              <div className="schema-form-grid">
                <Form.Item label="关联目标数据表" name="targetTableId" rules={[{ required: true, message: "请选择目标数据表" }]}>
                  <Select disabled={Boolean(editingField)} options={tables.map((table) => ({ value: table.id, label: businessTableDisplayName(table.name) }))} />
                </Form.Item>
                <Form.Item label="关联模式" name="multiple" valuePropName="checked">
                  <Switch disabled={Boolean(editingField)} checkedChildren="多关联" unCheckedChildren="单关联" />
                </Form.Item>
              </div>
            ) : null}
            {fieldFormType === "attachment" ? (
              <div className="schema-form-grid">
                <Form.Item label="允许多个文件" name="multiple" valuePropName="checked">
                  <Switch
                    checkedChildren="多文件"
                    unCheckedChildren="单文件"
                    onChange={(multiple) => {
                      if (!multiple) fieldForm.setFieldValue("maxFiles", 1);
                      else if ((fieldForm.getFieldValue("maxFiles") ?? 1) < 2) fieldForm.setFieldValue("maxFiles", 10);
                    }}
                  />
                </Form.Item>
                <Form.Item
                  label="最多文件数"
                  name="maxFiles"
                  rules={[{ required: true }, { type: "number", min: 1, max: 10 }]}
                >
                  <InputNumber min={1} max={10} precision={0} disabled={!watchedMultiple} />
                </Form.Item>
              </div>
            ) : null}
            {fieldFormType === "formula" ? (
              <div className="formula-field-editor">
                <Form.Item label="结果类型" name="formulaResultType" rules={[{ required: true, message: "请选择结果类型" }]}>
                  <Select
                    onChange={(resultType: FormulaResultType) => {
                      if (resultType === "number") fieldForm.setFieldValue("precision", 0);
                      if (resultType === "currency") fieldForm.setFieldsValue({ currency: "CNY", precision: 2 });
                      if (resultType === "date") fieldForm.setFieldsValue({ includeTime: false, dateFormat: "YYYY-MM-DD" });
                    }}
                    options={[
                      { value: "text", label: "文本" },
                      { value: "number", label: "数字" },
                      { value: "currency", label: "金额" },
                      { value: "date", label: "日期" },
                      { value: "checkbox", label: "复选框" },
                    ]}
                  />
                </Form.Item>
                {watchedFormulaResultType === "number" ? (
                  <Form.Item label="结果小数位数" name="precision" rules={[{ type: "number", min: 0, max: 10 }]}>
                    <InputNumber min={0} max={10} precision={0} />
                  </Form.Item>
                ) : null}
                {watchedFormulaResultType === "currency" ? (
                  <div className="schema-form-grid">
                    <Form.Item
                      label="结果货币代码"
                      name="currency"
                      rules={[{ required: true }, { pattern: /^[A-Za-z]{3}$/, message: "请输入三个字母的货币代码" }]}
                    >
                      <Input maxLength={3} />
                    </Form.Item>
                    <Form.Item label="结果小数位数" name="precision" rules={[{ type: "number", min: 0, max: 6 }]}>
                      <InputNumber min={0} max={6} precision={0} />
                    </Form.Item>
                  </div>
                ) : null}
                {watchedFormulaResultType === "date" ? (
                  <div className="schema-form-grid">
                    <Form.Item label="结果日期格式" name="dateFormat">
                      <Select options={[{ value: "YYYY-MM-DD", label: "YYYY-MM-DD" }, { value: "YYYY/MM/DD", label: "YYYY/MM/DD" }]} />
                    </Form.Item>
                    <Form.Item label="结果包含时间" name="includeTime" valuePropName="checked">
                      <Switch />
                    </Form.Item>
                  </div>
                ) : null}
                <Form.Item label="插入字段">
                  <Select
                    aria-label="插入公式字段"
                    placeholder="选择同表字段"
                    value={undefined}
                    options={fields
                      .filter((field) => field.id !== editingField?.id && !["multi_select", "relation", "attachment", "lookup", "rollup"].includes(field.fieldType))
                      .map((field) => ({ value: field.id, label: `${field.name} · ${FIELD_TYPE_LABELS[field.fieldType as BasicEditableFieldType] ?? field.fieldType}` }))}
                    onChange={(fieldId: string) => {
                      const current = fieldForm.getFieldValue("expression") ?? "";
                      fieldForm.setFieldValue("expression", `${current}${current && !/\s$/.test(current) ? " " : ""}FIELD("${fieldId}")`);
                    }}
                  />
                </Form.Item>
                <Form.Item
                  label="公式表达式"
                  name="expression"
                  rules={[{ required: true, message: "请输入公式表达式" }, { max: 4000, message: "公式不能超过 4000 个字符" }]}
                >
                  <Input.TextArea aria-label="公式表达式" autoSize={{ minRows: 4, maxRows: 10 }} maxLength={4000} />
                </Form.Item>
                <Button onClick={() => void validateFormula()}>验证公式</Button>
              </div>
            ) : null}
            {fieldFormType === "lookup" || fieldFormType === "rollup" ? (
              <div className="formula-field-editor">
                <Form.Item
                  label="关联字段"
                  name="relationFieldId"
                  rules={[{ required: true, message: "请选择当前表中的关联字段" }]}
                >
                  <Select
                    aria-label="计算字段关联字段"
                    options={fields
                      .filter((field) => field.fieldType === "relation")
                      .map((field) => ({ value: field.id, label: field.name }))}
                    onChange={() => fieldForm.setFieldValue("targetFieldId", undefined)}
                    placeholder="选择 Relation 字段"
                  />
                </Form.Item>
                {fieldFormType === "rollup" ? (
                  <Form.Item label="汇总方式" name="aggregation" rules={[{ required: true }]}>
                    <Select
                      aria-label="汇总方式"
                      onChange={() => fieldForm.setFieldValue("targetFieldId", undefined)}
                      options={[
                        { value: "count", label: "COUNT · 关联记录数" },
                        { value: "count_non_empty", label: "COUNT_NON_EMPTY · 非空值数" },
                        { value: "sum", label: "SUM · 求和" },
                        { value: "average", label: "AVERAGE · 平均值" },
                        { value: "min", label: "MIN · 最小值" },
                        { value: "max", label: "MAX · 最大值" },
                      ]}
                    />
                  </Form.Item>
                ) : null}
                {fieldFormType === "lookup" || watchedAggregation !== "count" ? (
                  <Form.Item
                    label="目标字段"
                    name="targetFieldId"
                    rules={[{ required: true, message: "请选择兼容的目标字段" }]}
                  >
                    <Select
                      aria-label="计算目标字段"
                      disabled={!watchedRelationFieldId}
                      options={computedTargetOptions}
                      placeholder={watchedRelationFieldId ? "选择目标字段" : "请先选择关联字段"}
                    />
                  </Form.Item>
                ) : null}
                {watchedRelationFieldId && (fieldFormType === "lookup" || watchedAggregation !== "count") && computedTargetOptions.length === 0 ? (
                  <Alert type="warning" showIcon message="目标表中没有与当前计算方式兼容的字段" />
                ) : null}
              </div>
            ) : null}

            <div className="schema-field-flags">
              <Form.Item label="必填" name="required" valuePropName="checked">
                <Switch disabled={["attachment", "formula", "lookup", "rollup"].includes(fieldFormType)} />
              </Form.Item>
              <Form.Item label="只读" name="readonly" valuePropName="checked">
                <Switch disabled={["formula", "lookup", "rollup"].includes(fieldFormType)} />
              </Form.Item>
              <Form.Item label="唯一值" name="uniqueValue" valuePropName="checked">
                <Switch disabled={["attachment", "relation", "formula", "lookup", "rollup"].includes(fieldFormType)} />
              </Form.Item>
            </div>
            <div className="admin-modal-actions">
              <Button onClick={() => setFieldModalOpen(false)}>取消</Button>
              <Button htmlType="submit" loading={submitting} type="primary">
                {editingField ? "保存字段" : "创建字段"}
              </Button>
            </div>
          </Form>
        </Modal> : null}

        <Modal
          destroyOnHidden
          footer={null}
          open={Boolean(optionsField)}
          title={`选项管理${optionsField ? `：${optionsField.name}` : ""}`}
          width={620}
          onCancel={() => setOptionsField(null)}
        >
          <Form<OptionFormValues>
            clearOnDestroy
            className="schema-option-form"
            initialValues={
              editingOption
                ? {
                    label: editingOption.label,
                    color: editingOption.color ?? undefined,
                  }
                : { label: "", color: undefined }
            }
            key={editingOption?.id ?? `new-${optionsField?.id ?? "closed"}`}
            layout="inline"
            onFinish={(values) => void saveOption(values)}
          >
            <Form.Item
              name="label"
              rules={[
                { required: true, message: "请输入选项名称" },
                { max: 120 },
              ]}
            >
              <Input aria-label="选项名称" placeholder="选项名称" maxLength={120} />
            </Form.Item>
            <Form.Item name="color">
              <Select
                allowClear
                aria-label="选项颜色"
                placeholder="颜色"
                options={OPTION_COLORS.map((color) => ({
                  value: color,
                  label: <Tag color={color}>{color}</Tag>,
                }))}
              />
            </Form.Item>
            <Button htmlType="submit" loading={submitting} type="primary">
              {editingOption ? "保存选项" : "新增选项"}
            </Button>
            {editingOption ? (
              <Button
                onClick={() => {
                  setEditingOption(null);
                }}
              >
                取消编辑
              </Button>
            ) : null}
          </Form>
          <Table<ManagedFieldOption>
            className="schema-options-table"
            columns={optionColumns}
            dataSource={options}
            pagination={false}
            rowKey="id"
            size="small"
          />
        </Modal>
      </AdminShell>
    </AdminRoute>
  );
}
