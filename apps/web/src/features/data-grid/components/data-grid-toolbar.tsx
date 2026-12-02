"use client";

import {
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  ExportOutlined,
  FileExcelOutlined,
  ImportOutlined,
  SortAscendingOutlined,
  MoreOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Input, Tooltip } from "antd";
import type { EffectiveTablePermission } from "@internal-multitable/shared";


interface DataGridToolbarProps {
  permission: EffectiveTablePermission;
  canEditCells?: boolean;
  canDelete?: boolean;
  search: string;
  total: number;
  selectedCount: number;
  refreshing: boolean;
  onCreate(): void;
  onDeleteSelected(): void;
  onRefresh(): void;
  onSearch(value: string): void;
  onOpenFilter?(): void;
  onOpenSort?(): void;
  onOpenGroup?(): void;
  onOpenFields?(): void;
  onOpenFill?(): void;
  onResetView?(): void;
  hasPersonalView?: boolean;
  autoSaveStatus?: "idle" | "saving" | "error";
  canTransfer?: boolean;
  canImport?: boolean;
  canExportTemplate?: boolean;
  showCreate?: boolean;
  showImport?: boolean;
  onImport?(): void;
  onExport?(): void;
  onExportTemplate?(): void;
  businessTableName?: string;
}

const businessSearchPlaceholders: Record<string, string> = {
  客户合同信息总表: "搜索客户单位、标准名称、联系人",
  客户管理表: "搜索客户单位、标准名称",
  合同管理表: "搜索标准名称、客户单位",
  标准库: "搜索标准名称或标准编号",
  单位信息库: "搜索单位名称或简称",
  参编名单导入表: "搜索导入标准或批次",
};

export function DataGridToolbar(props: DataGridToolbarProps) {
  const canEdit = props.canEditCells ?? (props.permission === "edit" || props.permission === "manage" || props.permission === "admin");
  const canDelete = props.canDelete ?? (props.permission === "manage" || props.permission === "admin");
  const placeholder = businessSearchPlaceholders[props.businessTableName ?? ""] ?? "搜索";
  return (
    <div className="data-grid-toolbar">
      <div className="data-grid-toolbar-tools">
        {props.showCreate !== false ? (
          <Button className="toolbar-create-record" icon={<PlusOutlined />} disabled={!canEdit} type="primary" onClick={props.onCreate}>
            新增记录
          </Button>
        ) : null}
        <Button className="toolbar-tool" type="text" aria-label="排序" icon={<SortAscendingOutlined />} onClick={props.onOpenSort}>排序</Button>
        {props.canTransfer ? <Button className="toolbar-tool" type="text" icon={<ExportOutlined />} onClick={props.onExport}>导出</Button> : null}
        {props.canImport || props.canExportTemplate ? (
          <Dropdown
            menu={{ items: [
              ...(props.canExportTemplate ? [{ key: "template", label: "导出空模板", icon: <FileExcelOutlined /> }] : []),
              ...(props.canImport && props.showImport !== false ? [{ key: "import", label: "导入数据", icon: <ImportOutlined /> }] : []),
            ], onClick: ({ key }) => {
              if (key === "template") props.onExportTemplate?.();
              if (key === "import") props.onImport?.();
            } }}
            trigger={["click"]}
          >
            <Button className="toolbar-tool" type="text" icon={<MoreOutlined />}>更多操作<DownOutlined aria-hidden="true" /></Button>
          </Dropdown>
        ) : null}
        {props.autoSaveStatus === "error" ? <span className="toolbar-auto-save-status error">保存失败</span> : null}
        {props.selectedCount > 0 ? (
          <Button
            className="toolbar-tool toolbar-delete-selected"
            type="text"
            danger
            icon={<DeleteOutlined />}
            disabled={!canDelete}
            onClick={props.onDeleteSelected}
          >
            删除 {props.selectedCount}
          </Button>
        ) : null}
      </div>
      <div className="data-grid-toolbar-search-area">
        <Input
          allowClear
          aria-label="搜索当前表"
          className="data-grid-search"
          prefix={<SearchOutlined />}
          placeholder={placeholder}
          value={props.search}
          onChange={(event) => props.onSearch(event.target.value)}
        />
        <Tooltip title="刷新记录">
          <Button
            aria-label="刷新记录"
            className="toolbar-refresh"
            type="text"
            icon={<ReloadOutlined spin={props.refreshing} />}
            onClick={props.onRefresh}
          />
        </Tooltip>
      </div>
    </div>
  );
}
