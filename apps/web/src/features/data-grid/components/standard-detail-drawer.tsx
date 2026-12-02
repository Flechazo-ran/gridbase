"use client";

import { DeleteOutlined, EyeOutlined, ReloadOutlined } from "@ant-design/icons";
import { Alert, Button, Descriptions, Drawer, Empty, Popconfirm, Space, Spin, Table, Tag, Typography, message } from "antd";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { participantImportApi, type StandardBusinessDetail } from "../../../services/api-client";

interface StandardDetailDrawerProps {
  standardId: string;
  contractTableId: string | null;
  unitTableId: string | null;
  contractTableSlug?: string | null;
  unitTableSlug?: string | null;
  onClose(): void;
  onChanged(): void;
}

const money = (value: number) => `¥${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function StandardDetailDrawer({ standardId, contractTableId, unitTableId, contractTableSlug, unitTableSlug, onClose, onChanged }: StandardDetailDrawerProps) {
  const [detail, setDetail] = useState<StandardBusinessDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [messageApi, context] = message.useMessage();
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await participantImportApi.standardDetail(standardId, signal));
    } catch (loadError: unknown) {
      if (!(loadError instanceof DOMException && loadError.name === "AbortError")) setError(loadError instanceof Error ? loadError.message : "标准详情加载失败");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [standardId]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const removeParticipant = async (participantKey: string) => {
    setDeleting(participantKey);
    try {
      if (!detail) return;
      await participantImportApi.deleteStandardParticipant(standardId, participantKey, detail.list.currentVersion);
      messageApi.success("参编关系已删除");
      await load();
      onChanged();
    } catch (repairError: unknown) {
      messageApi.error(repairError instanceof Error ? repairError.message : "删除参编关系失败");
    } finally {
      setDeleting(null);
    }
  };

  return (
    <Drawer open width={760} title={detail?.standard.name ?? "标准详情"} onClose={onClose} rootClassName="standard-business-drawer">
      {context}
      {loading ? <div className="standard-detail-loading"><Spin /></div> : null}
      {error ? <Alert showIcon type="error" message={error} action={<Button icon={<ReloadOutlined />} onClick={() => void load()}>重试</Button>} /> : null}
      {detail ? (
        <Space direction="vertical" size={24} style={{ width: "100%" }}>
          <section>
            <Typography.Title level={4}>基础信息</Typography.Title>
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="标准名称" span={2}>{detail.standard.name}</Descriptions.Item>
              <Descriptions.Item label="标准编号">{detail.standard.code ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="标准类型">{detail.standard.type ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="标准状态">{detail.standard.status ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="备注">{detail.standard.notes ?? "-"}</Descriptions.Item>
              <Descriptions.Item label="正式名单">{detail.list.status === "IMPORTED" ? `V${detail.list.currentVersion}` : "名单未导入"}</Descriptions.Item>
              <Descriptions.Item label="最近导入">{detail.list.importedAt ? `${new Date(detail.list.importedAt).toLocaleString("zh-CN")} · ${detail.list.importedBy ?? "未知用户"}` : "-"}</Descriptions.Item>
            </Descriptions>
          </section>
          <section>
            <Typography.Title level={4}>关联统计</Typography.Title>
            <Descriptions bordered column={3} size="small">
              <Descriptions.Item label="参编单位">{detail.stats.participantCount}</Descriptions.Item>
              <Descriptions.Item label="关联合同">{detail.stats.contractCount}</Descriptions.Item>
              <Descriptions.Item label="异常单位">{detail.stats.exceptionCount}</Descriptions.Item>
              <Descriptions.Item label="合同金额">{money(detail.stats.contractAmount)}</Descriptions.Item>
              <Descriptions.Item label="累计到账">{money(detail.stats.receivedAmount)}</Descriptions.Item>
              <Descriptions.Item label="异常应收">{money(detail.stats.remainingAmount)}</Descriptions.Item>
            </Descriptions>
          </section>
          <section>
            <Typography.Title level={4}>参编单位</Typography.Title>
            <Table
              rowKey="unitId"
              pagination={false}
              dataSource={detail.participants}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无参编单位" /> }}
              columns={[
                { title: "原始顺序", dataIndex: "originalOrder", width: 88, render: (value) => value ?? "—" },
                { title: "单位名称", dataIndex: "name" },
                { title: "单位简称", dataIndex: "abbreviation", render: (value) => value ?? "-" },
                { title: "单位类型", dataIndex: "type", render: (value) => value ?? "-" },
                { title: "参编/合同状态", dataIndex: "status", render: (value) => <Tag color={value === "已参编未签合同" ? "gold" : "green"}>{value}</Tag> },
                { title: "操作", width: 120, render: (_, row) => (
                  <Popconfirm title="删除这条参编关系？" description="只删除当前标准的参编关系，不会删除单位信息库记录。" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void removeParticipant(row.participantKey)}>
                    <Button danger type="text" size="small" icon={<DeleteOutlined />} disabled={!detail.canEdit} loading={deleting === row.participantKey}>删除</Button>
                  </Popconfirm>
                ) },
              ]}
            />
          </section>
          <section className="standard-exception-section">
            <Typography.Title level={4}>已签合同但未列入参编名单</Typography.Title>
            {detail.exceptions.length === 0 ? <Alert showIcon type="success" message="当前没有异常单位" /> : (
              <Table
                rowKey="unitId"
                pagination={false}
                dataSource={detail.exceptions}
                columns={[
                  {
                    title: "单位",
                    dataIndex: "name",
                    render: (value, row) => (
                      <Space direction="vertical" size={2}>
                        <span>{value}{row.abbreviation ? `（${row.abbreviation}）` : ""}</span>
                        {unitTableId ? (
                          <Link href={`/tables/${unitTableSlug ?? unitTableId}?record=${encodeURIComponent(row.unitId)}`}>
                            <Button type="link" size="small" icon={<EyeOutlined />}>查看单位</Button>
                          </Link>
                        ) : null}
                      </Space>
                    ),
                  },
                  {
                    title: "对应合同",
                    render: (_, row) => (
                      <Space direction="vertical" size={4}>
                        {row.contracts.map((contract) => (
                          <Space key={contract.id} wrap>
                            <span>{contract.signedDate ?? "未填写日期"} · {money(contract.amount)} · 应收 {money(contract.remaining)}</span>
                            {contractTableId ? (
                              <Link href={`/tables/${contractTableSlug ?? contractTableId}?record=${encodeURIComponent(contract.id)}`}>
                                <Button type="link" size="small" icon={<EyeOutlined />}>查看合同</Button>
                              </Link>
                            ) : null}
                          </Space>
                        ))}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </section>
        </Space>
      ) : null}
    </Drawer>
  );
}
