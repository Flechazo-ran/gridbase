"use client";

import { SaveOutlined } from "@ant-design/icons";
import { Alert, Button, Empty, message, Select, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  TABLE_PERMISSIONS,
  type TablePermission,
} from "@internal-multitable/shared";

import { AdminRoute } from "../../../components/admin-route";
import { AdminShell } from "../../../components/admin-shell";
import { useAuth } from "../../../auth/auth-context";
import {
  ApiClientError,
  permissionsApi,
  usersApi,
  type ManagedUser,
  type PermissionMatrix,
  type UserPermission,
} from "../../../services/api-client";

const permissionLabels: Record<TablePermission, string> = {
  view: "查看",
  edit: "编辑",
  manage: "管理",
};

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}

export default function PermissionsAdminPage() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>();
  const [matrix, setMatrix] = useState<PermissionMatrix | null>(null);
  const [permissions, setPermissions] = useState<UserPermission[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingMatrix, setLoadingMatrix] = useState(false);
  const [saving, setSaving] = useState(false);
  const [messageApi, messageContext] = message.useMessage();

  useEffect(() => {
    if (!currentUser?.isAdmin) {
      setLoadingUsers(false);
      return;
    }
    let active = true;
    void usersApi
      .list()
      .then((result) => {
        if (active) setUsers(result);
      })
      .catch((error: unknown) => {
        messageApi.error(errorMessage(error, "用户列表加载失败"));
      })
      .finally(() => {
        if (active) setLoadingUsers(false);
      });
    return () => {
      active = false;
    };
  }, [currentUser, messageApi]);

  const loadMatrix = useCallback(
    async (userId: string): Promise<void> => {
      setLoadingMatrix(true);
      try {
        const result = await permissionsApi.get(userId);
        setMatrix(result);
        setPermissions(result.permissions);
      } catch (error: unknown) {
        setMatrix(null);
        setPermissions([]);
        messageApi.error(errorMessage(error, "权限配置加载失败"));
      } finally {
        setLoadingMatrix(false);
      }
    },
    [messageApi],
  );

  const columns = useMemo<ColumnsType<UserPermission>>(
    () => [
      {
        title: "数据表",
        dataIndex: "tableName",
        key: "tableName",
        width: "45%",
        render: (value: string) => <Typography.Text strong>{value}</Typography.Text>,
      },
      {
        title: "权限",
        dataIndex: "permission",
        key: "permission",
        render: (value: TablePermission | null, record) => (
          <Select<TablePermission>
            allowClear
            aria-label={`${record.tableName} 权限`}
            placeholder="未授权"
            value={value}
            options={TABLE_PERMISSIONS.map((permission) => ({
              value: permission,
              label: permissionLabels[permission],
            }))}
            onChange={(nextPermission) => {
              setPermissions((current) =>
                current.map((item) =>
                  item.tableId === record.tableId
                    ? { ...item, permission: nextPermission }
                    : item,
                ),
              );
            }}
            onClear={() => setPermissions((current) => current.map((item) =>
              item.tableId === record.tableId ? { ...item, permission: null } : item,
            ))}
          />
        ),
      },
    ],
    [],
  );

  const save = async (): Promise<void> => {
    if (!selectedUserId || matrix?.implicitAdmin) return;
    setSaving(true);
    try {
      const result = await permissionsApi.replace(
        selectedUserId,
        permissions.flatMap(({ tableId, permission }) => permission ? [{ tableId, permission }] : []),
      );
      setMatrix(result);
      setPermissions(result.permissions);
      messageApi.success("权限配置已保存");
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "权限配置保存失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminRoute>
      {messageContext}
      <AdminShell
        title="权限管理"
        description="按用户配置数据表访问等级"
        actions={
          <Button
            disabled={!matrix || matrix.implicitAdmin || permissions.length === 0}
            icon={<SaveOutlined />}
            loading={saving}
            type="primary"
            onClick={() => void save()}
          >
            保存权限
          </Button>
        }
      >
        <section className="permission-user-picker" aria-label="选择用户">
          <Typography.Text strong>用户</Typography.Text>
          <Select
            showSearch
            aria-label="选择权限用户"
            filterOption={(input, option) =>
              String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())
            }
            loading={loadingUsers}
            optionFilterProp="label"
            placeholder="选择需要配置权限的用户"
            value={selectedUserId}
            options={users.map((user) => ({
              value: user.id,
              label: `${user.displayName} (${user.username})${user.isAdmin ? " · 系统管理员" : ""}`,
            }))}
            onChange={(userId: string) => {
              setSelectedUserId(userId);
              void loadMatrix(userId);
            }}
          />
        </section>

        <section className="admin-surface permission-surface" aria-label="数据表权限矩阵">
          {!selectedUserId ? (
            <Empty description="请选择用户以配置数据表权限" />
          ) : loadingMatrix ? (
            <Table<UserPermission> columns={columns} dataSource={[]} loading pagination={false} />
          ) : matrix?.implicitAdmin ? (
            <Alert
              type="info"
              showIcon
              message="系统管理员默认拥有所有数据表权限，无需单独分配。"
            />
          ) : permissions.length === 0 ? (
            <Empty description="当前暂无数据表，请在后续数据表管理功能中创建。" />
          ) : (
            <Table<UserPermission>
              columns={columns}
              dataSource={permissions}
              pagination={false}
              rowKey="tableId"
              scroll={{ x: 720 }}
            />
          )}
        </section>
      </AdminShell>
    </AdminRoute>
  );
}
