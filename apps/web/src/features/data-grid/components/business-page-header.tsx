import {
  BankOutlined,
  BookOutlined,
  ExportOutlined,
  FileTextOutlined,
  PlusOutlined,
  ProfileOutlined,
  TeamOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import type { FieldDefinition, TableRecordDto } from "@internal-multitable/shared";
import { Button, Typography } from "antd";
import { useEffect, useState, type ReactNode } from "react";

import { recordsApi } from "../../../services/api-client";

interface BusinessPageHeaderProps {
  surfaceKey: string;
  title: string;
  tableId: string;
  permissionLabel: string;
  permission: string;
  fields: FieldDefinition[];
  records: TableRecordDto[];
  total: number;
  loading: boolean;
  canCreate: boolean;
  canExport?: boolean;
  onCreate(): void;
  onExport?(): void;
}

interface PagePresentation {
  description?: string;
  group: "合同业务" | "基础数据";
  icon: ReactNode;
  createLabel?: string;
  headerExport?: boolean;
  metrics?: Array<{
    label: string;
    field?: string;
    statusField?: string;
    statusLabel?: string;
    format?: "count" | "currency";
  }>;
}

const pagePresentations: Record<string, PagePresentation> = {
  "contracts-overview": {
    group: "合同业务",
    icon: <FileTextOutlined />,
    createLabel: "新建合同",
    headerExport: true,
    metrics: [
      { label: "合同总数", format: "count" },
      { label: "合同总金额", field: "合同金额", format: "currency" },
      { label: "累计到账", field: "累计到账金额", format: "currency" },
      { label: "剩余应收", field: "剩余应收", format: "currency" },
      {
        label: "已签合同但未列入参编名单",
        statusField: "参编状态",
        statusLabel: "已签合同但未列入参编名单",
        format: "count",
      },
    ],
  },
  "customer-management": {
    group: "合同业务",
    icon: <TeamOutlined />,
  },
  "contract-management": {
    group: "合同业务",
    icon: <ProfileOutlined />,
  },
  standards: {
    description: "统一维护标准、参编单位与合同名单核对信息",
    group: "基础数据",
    icon: <BookOutlined />,
    createLabel: "新增标准",
    metrics: [
      { label: "标准总数", format: "count" },
      { label: "参编单位", field: "参编单位数", format: "count" },
      { label: "已签合同参编", field: "已签合同参编数", format: "count" },
      { label: "已参编未签合同", field: "已参编未签合同数", format: "count" },
    ],
  },
  units: {
    description: "维护客户与参编单位主数据及引用关系",
    group: "基础数据",
    icon: <BankOutlined />,
    createLabel: "新增单位",
  },
  "participant-imports": {
    description: "选择标准后，可直接粘贴 Word、PDF 或其他来源中的完整参编单位名单。",
    group: "基础数据",
    icon: <UploadOutlined />,
  },
};

function sumField(records: TableRecordDto[], fields: FieldDefinition[], fieldName: string): number {
  const field = fields.find((candidate) => candidate.name === fieldName);
  if (!field) return 0;
  return records.reduce((sum, record) => {
    const value = record.data[field.id];
    return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
  }, 0);
}

function formatMetric(value: number, format: "count" | "currency"): string {
  const formatted = new Intl.NumberFormat("zh-CN", {
    maximumFractionDigits: format === "currency" ? 2 : 0,
    minimumFractionDigits: 0,
  }).format(value);
  return format === "currency" ? `¥${formatted}` : formatted;
}

function countStatus(
  records: TableRecordDto[],
  fields: FieldDefinition[],
  fieldName: string,
  label: string,
): number {
  const field = fields.find((candidate) => candidate.name === fieldName);
  if (!field) return 0;
  const optionIds = new Set(
    field.options.filter((option) => option.label === label).map((option) => option.id),
  );
  return records.filter((record) => optionIds.has(String(record.data[field.id] ?? ""))).length;
}

export function BusinessPageHeader(props: BusinessPageHeaderProps) {
  const presentation: PagePresentation = pagePresentations[props.surfaceKey] ?? {
    description: "查看和管理当前业务数据",
    group: "基础数据" as const,
    icon: <FileTextOutlined />,
  };
  const [summaryResult, setSummaryResult] = useState<{
    tableId: string;
    data: { total: number; numericSums: Record<string, number>; optionCounts: Record<string, Record<string, number>> };
  } | null>(null);
  const summary = props.surfaceKey === "contracts-overview" && summaryResult?.tableId === props.tableId
    ? summaryResult.data
    : null;
  const summaryRefreshKey = props.records.map((record) => `${record.id}:${record.version}`).join("|");
  useEffect(() => {
    if (props.surfaceKey !== "contracts-overview") return;
    const controller = new AbortController();
    void recordsApi.summary(props.tableId, controller.signal)
      .then((data) => setSummaryResult({ tableId: props.tableId, data }))
      .catch(() => setSummaryResult(null));
    return () => controller.abort();
  }, [props.surfaceKey, props.tableId, summaryRefreshKey]);

  return (
    <section
      className={`business-page-header${presentation.description ? "" : " is-compact"}`}
      aria-labelledby="business-page-title"
    >
      <div className="business-breadcrumb" aria-label="面包屑">
        <span>业务工作台</span>
        <span aria-hidden="true">/</span>
        <span>{presentation.group}</span>
        <span aria-hidden="true">/</span>
        <strong>{props.title}</strong>
      </div>
      <div className="business-page-heading">
        <div className="business-page-title-group">
          <span className="business-page-icon" aria-hidden="true">{presentation.icon}</span>
          <div>
            <div className="business-page-title-line">
              <Typography.Title id="business-page-title" level={1}>{props.title}</Typography.Title>
              <span className={`table-permission table-permission-${props.permission}`}>{props.permissionLabel}</span>
            </div>
            {presentation.description ? (
              <Typography.Paragraph>{presentation.description}</Typography.Paragraph>
            ) : null}
          </div>
        </div>
        <div className="business-page-actions">
          {presentation.headerExport && props.canExport ? (
            <Button className="business-secondary-action" icon={<ExportOutlined />} onClick={props.onExport}>导出</Button>
          ) : null}
          {presentation.createLabel && props.canCreate ? (
            <Button
              className="business-primary-action"
              type="primary"
              icon={<PlusOutlined />}
              onClick={props.onCreate}
            >
              {presentation.createLabel}
            </Button>
          ) : null}
        </div>
      </div>
      {presentation.metrics ? (
        <div className="business-page-summary" aria-label={`${props.title}统计`} aria-busy={props.loading}>
          {presentation.metrics.map((metric, index) => {
            const field = metric.field ? props.fields.find((candidate) => candidate.name === metric.field) : undefined;
            const statusField = metric.statusField ? props.fields.find((candidate) => candidate.name === metric.statusField) : undefined;
            const statusOption = metric.statusLabel ? statusField?.options.find((option) => option.label === metric.statusLabel) : undefined;
            const value = summary && metric.statusField && statusField && statusOption
              ? summary.optionCounts[statusField.id]?.[statusOption.id] ?? 0
              : summary && field
                ? summary.numericSums[field.id] ?? 0
                : metric.statusField && metric.statusLabel
                  ? countStatus(props.records, props.fields, metric.statusField, metric.statusLabel)
                  : metric.field
                    ? sumField(props.records, props.fields, metric.field)
                    : props.total;
            return (
              <div className="business-stat" key={metric.label}>
                <span>{metric.label}</span>
                <strong className={index === 3 ? "business-stat-emphasis" : undefined}>
                  {(metric.field || metric.statusField) && props.surfaceKey === "contracts-overview" && !summary
                    ? "—"
                    : formatMetric(value, metric.format ?? "count")}
                </strong>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export function businessSurfaceIcon(surfaceKey: string): ReactNode {
  return pagePresentations[surfaceKey]?.icon ?? <FileTextOutlined />;
}
