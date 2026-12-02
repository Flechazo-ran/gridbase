"use client";

import { DeleteOutlined, ReloadOutlined, SearchOutlined, UndoOutlined } from "@ant-design/icons";
import { Alert, Button, DatePicker, Empty, Input, message, Modal, Select, Space, Table, Tabs, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { TrashItemDto, TrashResourceType } from "@internal-multitable/shared";
import { AdminRoute } from "../../../components/admin-route";
import { AdminShell } from "../../../components/admin-shell";
import { ApiClientError, tablesApi, trashApi, type ManagedTable } from "../../../services/api-client";
import { businessTableDisplayName } from "../../../utils/business-names";

const labels: Record<TrashResourceType, string> = { table: "数据表", field: "字段", record: "记录", view: "视图", attachment: "附件" };

function errorText(error: unknown): string {
  if (!(error instanceof ApiClientError)) return "操作失败，请稍后重试";
  const messages: Partial<Record<string, string>> = {
    UNIQUE_FIELD_CONFLICT: "恢复失败：当前数据中已有相同的唯一值。请先处理冲突记录。",
    TRASH_RESTORE_DEPENDENCY_CONFLICT: "恢复失败：资源依赖的表、字段或配置已不可用。请先恢复依赖资源。",
    TRASH_RESTORE_CONFLICT: "恢复失败：资源与当前结构或名称存在冲突。",
    FIELD_CONSTRAINT_CONFLICT: "恢复失败：历史数据不符合字段当前约束。",
    ATTACHMENT_LIMIT_EXCEEDED: "恢复失败：附件字段已达到文件数量上限。",
    ATTACHMENT_FILE_MISSING: "恢复失败：服务器中的附件文件已缺失。",
    RECORD_VERSION_CONFLICT: "恢复失败：Record 已被其他操作更新，请刷新后重试。",
    TRASH_RESOURCE_IN_USE: "永久删除被阻止：资源仍被其他数据或结构引用。",
    TRASH_RESOURCE_NOT_EMPTY: "永久删除被阻止：数据表中仍有 Record。",
    TRASH_RESOURCE_NOT_DELETED: "操作失败：资源当前不在回收站中。",
  };
  return messages[error.code] ?? error.message;
}

export default function TrashAdminPage() {
  const [items, setItems] = useState<TrashItemDto[]>([]);
  const [tables, setTables] = useState<ManagedTable[]>([]);
  const [resourceType, setResourceType] = useState<TrashResourceType>();
  const [tableId, setTableId] = useState<string>();
  const [search, setSearch] = useState("");
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [purgeItem, setPurgeItem] = useState<TrashItemDto | null>(null);
  const [restoreItem, setRestoreItem] = useState<TrashItemDto | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [workingId, setWorkingId] = useState<string>();
  const [messageApi, contextHolder] = message.useMessage();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await trashApi.list({ resourceType, tableId, search: search.trim() || undefined, deletedFrom: range?.[0]?.toISOString(), deletedTo: range?.[1]?.toISOString(), page, pageSize: 50 });
      setItems(response.items); setTotal(response.total);
    } catch (error: unknown) { messageApi.error(errorText(error)); }
    finally { setLoading(false); }
  }, [messageApi, page, range, resourceType, search, tableId]);

  useEffect(() => { void tablesApi.list().then(setTables).catch(() => setTables([])); }, []);
  useEffect(() => { void load(); }, [load]);

  const restore = useCallback(async (item: TrashItemDto): Promise<void> => {
    setWorkingId(item.id);
    try {
      await trashApi.restore(item.resourceType, item.id, item.metadata?.recordVersion as number | string | undefined);
      messageApi.success(`${labels[item.resourceType]}已恢复`);
      setRestoreItem(null);
      await load();
    } catch (error: unknown) { messageApi.error(errorText(error)); }
    finally { setWorkingId(undefined); }
  }, [load, messageApi]);

  const purge = async (): Promise<void> => {
    if (!purgeItem || confirmation !== "PERMANENT_DELETE") return;
    setWorkingId(purgeItem.id);
    try {
      await trashApi.purge(purgeItem.resourceType, purgeItem.id);
      messageApi.success("资源已永久删除");
      setPurgeItem(null); setConfirmation("");
      await load();
    } catch (error: unknown) { messageApi.error(errorText(error)); }
    finally { setWorkingId(undefined); }
  };

  const columns = useMemo<ColumnsType<TrashItemDto>>(() => [
    { title: "类型", dataIndex: "resourceType", width: 100, render: (value: TrashResourceType) => <Tag>{labels[value]}</Tag> },
    { title: "名称", dataIndex: "name", ellipsis: true, render: (value: string) => <Typography.Text strong>{value}</Typography.Text> },
    { title: "所属表", dataIndex: "tableName", width: 180, render: (value: string | null) => value ?? "-" },
    { title: "删除时间", dataIndex: "deletedAt", width: 190, render: (value: string) => dayjs(value).format("YYYY-MM-DD HH:mm:ss") },
    { title: "状态", width: 140, render: (_, item) => item.blockedReason ? <Tag color="warning">存在冲突</Tag> : <Tag color="default">可处理</Tag> },
    { title: "操作", width: 190, render: (_, item) => <Space>
      <Button aria-label={`恢复 ${item.name}`} disabled={!item.restorable} icon={<UndoOutlined />} loading={workingId === item.id} onClick={() => setRestoreItem(item)}>恢复</Button>
      <Button aria-label={`永久删除 ${item.name}`} danger disabled={!item.purgeable} icon={<DeleteOutlined />} onClick={() => { setPurgeItem(item); setConfirmation(""); }}>永久删除</Button>
    </Space> },
  ], [workingId]);

  return <AdminRoute>{contextHolder}<AdminShell title="回收站" description="恢复软删除资源，或在安全检查通过后执行永久删除" actions={<Button icon={<ReloadOutlined />} onClick={() => void load()}>刷新</Button>}>
    <section className="admin-surface trash-filters" aria-label="回收站筛选">
      <Tabs activeKey={resourceType ?? "all"} items={[{ key: "all", label: "全部" }, ...Object.entries(labels).map(([key, label]) => ({ key, label }))]} onChange={(key) => { setResourceType(key === "all" ? undefined : key as TrashResourceType); setPage(1); }} />
      <Space wrap>
        <Select allowClear aria-label="所属数据表" placeholder="全部数据表" style={{ width: 220 }} value={tableId} options={tables.map((table) => ({ value: table.id, label: businessTableDisplayName(table.name) }))} onChange={(value) => { setTableId(value); setPage(1); }} />
        <DatePicker.RangePicker aria-label="删除时间范围" showTime value={range} onChange={(value) => { setRange(value); setPage(1); }} />
        <Input aria-label="搜索回收资源" allowClear prefix={<SearchOutlined />} placeholder="搜索安全展示名称" style={{ width: 260 }} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
      </Space>
    </section>
    <section className="admin-surface" aria-label="回收资源列表">
      <Table rowKey={(item) => `${item.resourceType}:${item.id}`} columns={columns} dataSource={items} loading={loading} locale={{ emptyText: <Empty description="回收站中没有符合条件的资源" /> }} pagination={{ current: page, pageSize: 50, total, showSizeChanger: false, onChange: setPage }} scroll={{ x: 920 }} />
    </section>
    <Modal title={`恢复${restoreItem ? labels[restoreItem.resourceType] : "资源"}`} open={restoreItem !== null} okText="恢复" confirmLoading={restoreItem ? workingId === restoreItem.id : false} onOk={() => restoreItem ? void restore(restoreItem) : undefined} onCancel={() => setRestoreItem(null)}>
      <Typography.Paragraph>确认恢复 <Typography.Text strong>{restoreItem?.name}</Typography.Text>？服务器会按当前结构重新校验该资源。</Typography.Paragraph>
    </Modal>
    <Modal title="永久删除资源" open={purgeItem !== null} okText="永久删除" okButtonProps={{ danger: true, disabled: confirmation !== "PERMANENT_DELETE", loading: purgeItem ? workingId === purgeItem.id : false }} onOk={() => void purge()} onCancel={() => { setPurgeItem(null); setConfirmation(""); }}>
      <Alert showIcon type="error" message="此操作不可恢复" description="永久删除会移除数据库资源；附件可能同时删除物理文件。安全依赖检查未通过时服务器会拒绝操作。" />
      <Typography.Paragraph style={{ marginTop: 16 }}>输入 <Typography.Text code>PERMANENT_DELETE</Typography.Text> 继续：</Typography.Paragraph>
      <Input aria-label="永久删除确认文本" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
    </Modal>
  </AdminShell></AdminRoute>;
}
