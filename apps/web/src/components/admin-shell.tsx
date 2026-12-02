"use client";

import {
  DatabaseOutlined,
  DeleteOutlined,
  FileSearchOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { Typography } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { PropsWithChildren, ReactNode } from "react";

import { AccountMenu } from "./account-menu";
import { BrandIcon } from "./brand-icon";

interface AdminShellProps extends PropsWithChildren {
  actions?: ReactNode;
  description: string;
  title: string;
}

export function AdminShell({
  actions,
  children,
  description,
  title,
}: AdminShellProps) {
  const pathname = usePathname();

  return (
    <div className="workspace-shell">
      <header className="workspace-header admin-header">
        <Link className="workspace-brand" href="/">
          <BrandIcon />
          <Typography.Text strong>客户合同管理系统</Typography.Text>
        </Link>
        <nav className="admin-nav" aria-label="系统管理">
          <Link
            className={pathname === "/admin/tables" ? "active" : ""}
            href="/admin/tables"
          >
            <DatabaseOutlined /> 数据表管理
          </Link>
          <Link
            className={pathname === "/admin/trash" ? "active" : ""}
            href="/admin/trash"
          >
            <DeleteOutlined /> 回收站
          </Link>
          <Link
            className={pathname === "/admin/audit-logs" ? "active" : ""}
            href="/admin/audit-logs"
          >
            <FileSearchOutlined /> 审计日志
          </Link>
          <Link
            className={pathname === "/admin/members" || pathname === "/admin/users" || pathname === "/admin/permissions" ? "active" : ""}
            href="/admin/members"
          >
            <TeamOutlined /> 成员与权限
          </Link>
        </nav>
      </header>
      <main className="admin-main">
        <div className="admin-title-row">
          <div>
            <Typography.Title level={1}>{title}</Typography.Title>
            <Typography.Text type="secondary">{description}</Typography.Text>
          </div>
          {actions ? <div className="admin-title-actions">{actions}</div> : null}
        </div>
        {children}
      </main>
      <aside className="workspace-account-dock" aria-label="账号管理">
        <AccountMenu />
      </aside>
    </div>
  );
}
