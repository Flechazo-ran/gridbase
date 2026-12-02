"use client";

import { SearchOutlined } from "@ant-design/icons";
import { Collapse, DatePicker, Descriptions, Drawer, Input, message, Select, Space, Table, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useMemo, useState } from "react";

import { AUDIT_ACTIONS, type AuditAction, type AuditLogDetailDto, type AuditLogDto, type AuditResourceType } from "@internal-multitable/shared";
import { AdminRoute } from "../../../components/admin-route";
import { AdminShell } from "../../../components/admin-shell";
import { ApiClientError, auditApi, tablesApi, usersApi, type ManagedTable, type ManagedUser } from "../../../services/api-client";
import { businessTableDisplayName } from "../../../utils/business-names";

function errorText(error: unknown): string { return error instanceof ApiClientError ? error.message : "审计日志加载失败"; }
const resources: Array<{ value: AuditResourceType; label: string }> = [{ value: "table", label: "数据表" }, { value: "field", label: "字段" }, { value: "record", label: "记录" }, { value: "view", label: "视图" }, { value: "attachment", label: "附件" }, { value: "user", label: "用户" }, { value: "permission", label: "权限" }, { value: "import", label: "导入" }, { value: "export", label: "导出" }];

export default function AuditLogsAdminPage() {
  const [items, setItems] = useState<AuditLogDto[]>([]);
  const [detail, setDetail] = useState<AuditLogDetailDto | null>(null);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [tables, setTables] = useState<ManagedTable[]>([]);
  const [actorId, setActorId] = useState<string>(); const [action, setAction] = useState<AuditAction>(); const [resourceType, setResourceType] = useState<AuditResourceType>(); const [tableId, setTableId] = useState<string>(); const [search, setSearch] = useState("");
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null); const [page, setPage] = useState(1); const [total, setTotal] = useState(0); const [loading, setLoading] = useState(true);
  const [messageApi, holder] = message.useMessage();
  const load = useCallback(async () => { setLoading(true); try { const response = await auditApi.list({ actorId, action, resourceType, tableId, search: search.trim() || undefined, from: range?.[0]?.toISOString(), to: range?.[1]?.toISOString(), page, pageSize: 50 }); setItems(response.items); setTotal(response.total); } catch (error) { messageApi.error(errorText(error)); } finally { setLoading(false); } }, [action, actorId, messageApi, page, range, resourceType, search, tableId]);
  useEffect(() => { void Promise.all([usersApi.list(), tablesApi.list()]).then(([userRows, tableRows]) => { setUsers(userRows); setTables(tableRows); }).catch(() => undefined); }, []);
  useEffect(() => { void load(); }, [load]);
  const openDetail = async (id: string): Promise<void> => { try { setDetail(await auditApi.detail(id)); } catch (error) { messageApi.error(errorText(error)); } };
  const tableNames = useMemo(() => new Map(tables.map((table) => [table.id, businessTableDisplayName(table.name)])), [tables]);
  const columns = useMemo<ColumnsType<AuditLogDto>>(() => [
    { title: "时间", dataIndex: "createdAt", width: 190, render: (value: string) => dayjs(value).format("YYYY-MM-DD HH:mm:ss") },
    { title: "操作者", width: 150, render: (_, row) => row.actor.displayName ?? row.actor.username ?? row.actor.id ?? "已删除用户" },
    { title: "动作", width: 190, render: (_, row) => { const eventType = typeof row.metadata.eventType === "string" ? row.metadata.eventType : row.action; return <Space size={4}><Tag color={eventType === "RESOURCE_PURGED" ? "red" : row.action === "RESTORE" ? "green" : "blue"}>{eventType}</Tag></Space>; } },
    { title: "资源", width: 130, render: (_, row) => row.resourceType ?? "system" },
    { title: "所属表", dataIndex: "tableId", width: 180, ellipsis: true, render: (value: string | null) => value ? tableNames.get(value) ?? value : "-" },
    { title: "摘要", dataIndex: "summary", ellipsis: true, render: (value: string | null) => value ?? "-" },
  ], [tableNames]);
  return <AdminRoute>{holder}<AdminShell title="审计日志" description="只读查看系统关键操作，日志不会随业务资源永久删除">
    <section className="admin-surface audit-filters" aria-label="审计筛选"><Space wrap>
      <Select allowClear aria-label="操作者" placeholder="全部操作者" style={{ width: 180 }} value={actorId} options={users.map((user) => ({ value: user.id, label: `${user.displayName} (${user.username})` }))} onChange={(value) => { setActorId(value); setPage(1); }} />
      <Select allowClear aria-label="动作" placeholder="全部动作" style={{ width: 140 }} value={action} options={AUDIT_ACTIONS.map((value) => ({ value, label: value }))} onChange={(value) => { setAction(value); setPage(1); }} />
      <Select allowClear aria-label="资源类型" placeholder="全部资源" style={{ width: 150 }} value={resourceType} options={resources} onChange={(value) => { setResourceType(value); setPage(1); }} />
      <Select allowClear aria-label="数据表" placeholder="全部数据表" style={{ width: 200 }} value={tableId} options={tables.map((table) => ({ value: table.id, label: businessTableDisplayName(table.name) }))} onChange={(value) => { setTableId(value); setPage(1); }} />
      <DatePicker.RangePicker aria-label="审计时间范围" showTime value={range} onChange={(value) => { setRange(value); setPage(1); }} />
      <Input allowClear aria-label="搜索审计" prefix={<SearchOutlined />} placeholder="搜索操作者或资源快照" style={{ width: 240 }} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
    </Space></section>
    <section className="admin-surface" aria-label="审计日志列表"><Table rowKey="id" columns={columns} dataSource={items} loading={loading} onRow={(row) => ({ onClick: () => void openDetail(row.id), style: { cursor: "pointer" } })} pagination={{ current: page, pageSize: 50, total, showSizeChanger: false, onChange: setPage }} scroll={{ x: 1000 }} /></section>
    <Drawer title="审计详情" open={detail !== null} width={720} onClose={() => setDetail(null)}>
      {detail ? <Space direction="vertical" size="large" style={{ width: "100%" }}>
        <Descriptions size="small" column={1} bordered items={[
          { key: "time", label: "时间", children: dayjs(detail.createdAt).format("YYYY-MM-DD HH:mm:ss") },
          { key: "actor", label: "操作者", children: detail.actor.displayName ?? detail.actor.username ?? detail.actor.id ?? "已删除用户" },
          { key: "action", label: "动作", children: detail.action },
          { key: "resource", label: "资源", children: `${detail.resourceType ?? "system"}${detail.resourceId ? ` · ${detail.resourceId}` : ""}` },
        ]} />
        <Collapse className="audit-detail-sections" defaultActiveKey={["before", "after"]} items={[
          { key: "before", label: "Before", children: <AuditJson value={detail.before} /> },
          { key: "after", label: "After", children: <AuditJson value={detail.after} /> },
          { key: "metadata", label: "Metadata", children: <AuditJson value={detail.metadata} /> },
        ]} />
      </Space> : null}
    </Drawer>
  </AdminShell></AdminRoute>;
}

function AuditJson({ value }: { value: unknown }) {
  return <pre className="audit-json">{JSON.stringify(value, null, 2)}</pre>;
}
