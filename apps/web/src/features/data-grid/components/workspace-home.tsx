"use client";

import { DatabaseOutlined } from "@ant-design/icons";
import { Button, Empty, Result, Typography } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "../../../auth/auth-context";
import { AccountMenu } from "../../../components/account-menu";
import { BrandIcon } from "../../../components/brand-icon";
import { AuthLoading } from "../../../components/auth-loading";
import { tablesApi } from "../../../services/api-client";

export function WorkspaceHome() {
  const router = useRouter();
  const { loading, user } = useAuth();
  const [loadingTables, setLoadingTables] = useState(true);
  const [tableError, setTableError] = useState(false);
  const [requestRevision, setRequestRevision] = useState(0);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    const controller = new AbortController();
    void tablesApi.list(controller.signal)
      .then((tables) => {
        if (tables[0]) router.replace(`/tables/${tables[0].slug ?? tables[0].id}`);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTableError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTables(false);
      });
    return () => controller.abort();
  }, [loading, requestRevision, router, user]);

  if (loading || loadingTables || !user) return <AuthLoading />;
  if (tableError) {
    return (
      <div className="workspace-access-result">
        <Result
          status="error"
          title="数据表加载失败"
          subTitle="请检查网络连接后重试。"
          extra={
            <Button
              onClick={() => {
                setLoadingTables(true);
                setTableError(false);
                setRequestRevision((value) => value + 1);
              }}
            >
              重试
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="workspace-shell">
      <header className="workspace-header">
        <div className="workspace-brand">
          <BrandIcon />
          <Typography.Text strong>客户合同管理系统</Typography.Text>
        </div>
      </header>
      <main className="workspace-zero-state">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            user.isAdmin
              ? "当前暂无数据表。"
              : "当前没有可访问的数据表，请联系管理员分配权限。"
          }
        >
          {user.isAdmin ? (
            <Link href="/admin/tables"><Button type="primary" icon={<DatabaseOutlined />}>数据表管理</Button></Link>
          ) : null}
        </Empty>
      </main>
      <aside className="workspace-account-dock" aria-label="账号管理">
        <AccountMenu />
      </aside>
    </div>
  );
}
