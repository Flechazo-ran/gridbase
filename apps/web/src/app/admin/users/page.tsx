"use client";

import {
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  LockOutlined,
  PlusOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Form,
  Input,
  message,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import {
  TABLE_PERMISSIONS,
  type TablePermission,
} from "@internal-multitable/shared";

import { useAuth } from "../../../auth/auth-context";
import { AdminRoute } from "../../../components/admin-route";
import { AdminShell } from "../../../components/admin-shell";
import {
  ApiClientError,
  permissionsApi,
  usersApi,
  type ManagedUser,
  type PermissionMatrix,
  type UserPermission,
  type UserStatus,
} from "../../../services/api-client";
import { businessTableDisplayName } from "../../../utils/business-names";

const PERMISSION_TABLES = ["客户合同信息总表", "客户管理表", "合同管理表", "标准库", "单位信息库", "参编名单导入表"] as const;
const permissionLabels: Record<TablePermission | "admin", string> = {
  view: "查看",
  edit: "编辑",
  manage: "管理",
  admin: "系统管理员",
};

interface CreateUserValues {
  username: string;
  displayName: string;
}

interface EditUserValues {
  username: string;
  displayName: string;
  isAdmin: string;
  status: UserStatus;
}

function formatDate(value: string | null): string {
  if (!value) {
    return "-";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}


export default function UsersAdminPage() {
  const pathname = usePathname();
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [matrices, setMatrices] = useState<Record<string, PermissionMatrix>>({});
  const [loading, setLoading] = useState(true);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<UserStatus | undefined>();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedUser | null>(null);
  const [resetting, setResetting] = useState<ManagedUser | null>(null);
  const [permissionTarget, setPermissionTarget] = useState<ManagedUser | null>(null);
  const [permissionDraft, setPermissionDraft] = useState<UserPermission[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [messageApi, messageContext] = message.useMessage();
  const [modalApi, modalContext] = Modal.useModal();

  const loadUsers = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const nextUsers = await usersApi.list({ search: search || undefined, status });
      const nextMatrices = await Promise.all(
        nextUsers.map(async (member) => [member.id, await permissionsApi.get(member.id)] as const),
      );
      setUsers(nextUsers);
      setMatrices(Object.fromEntries(nextMatrices));
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "用户列表加载失败"));
    } finally {
      setLoading(false);
    }
  }, [messageApi, search, status]);

  useEffect(() => {
    if (currentUser?.isAdmin) {
      void loadUsers();
    }
  }, [currentUser, loadUsers]);

  const openEdit = (target: ManagedUser): void => {
    setEditing(target);
  };

  const openPermissions = (target: ManagedUser): void => {
    const matrix = matrices[target.id];
    if (!matrix || matrix.implicitAdmin) return;
    setPermissionTarget(target);
    setPermissionDraft(matrix.permissions);
  };

  const changeStatus = (target: ManagedUser): void => {
    const nextStatus: UserStatus = target.status === "active" ? "disabled" : "active";
    modalApi.confirm({
      title: nextStatus === "disabled" ? "禁用用户" : "启用用户",
      content:
        nextStatus === "disabled"
          ? `禁用 ${target.displayName} 后，该用户当前所有登录会话将立即失效。`
          : `启用 ${target.displayName} 后，该用户需要重新登录。`,
      okText: nextStatus === "disabled" ? "确认禁用" : "确认启用",
      okButtonProps: { danger: nextStatus === "disabled" },
      cancelText: "取消",
      async onOk() {
        try {
          await usersApi.update(target.id, { status: nextStatus });
          messageApi.success(nextStatus === "disabled" ? "用户已禁用" : "用户已启用");
          await loadUsers();
        } catch (error: unknown) {
          messageApi.error(errorMessage(error, "用户状态更新失败"));
          throw error;
        }
      },
    });
  };

  const deleteUser = (target: ManagedUser): void => {
    modalApi.confirm({
      title: pathname === "/admin/members" ? "删除成员" : "删除用户",
      content: `删除 ${target.displayName} 后，该账号将无法登录，当前所有登录会话会立即失效；历史操作记录仍会保留。`,
      okText: "确认删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      async onOk() {
        try {
          await usersApi.remove(target.id);
          messageApi.success(pathname === "/admin/members" ? "成员已删除" : "用户已删除");
          await loadUsers();
        } catch (error: unknown) {
          messageApi.error(errorMessage(error, "用户删除失败"));
          throw error;
        }
      },
    });
  };

  const columns: ColumnsType<ManagedUser> = [
      {
        title: "姓名",
        dataIndex: "displayName",
        key: "displayName",
        fixed: "left",
        width: 150,
        render: (value: string, record) => (
          <Space size={6}>
            <Typography.Text strong>{value}</Typography.Text>
            {record.id === currentUser?.id ? <Tag>当前账号</Tag> : null}
          </Space>
        ),
      },
      { title: "用户名", dataIndex: "username", key: "username", width: 150 },
      {
        title: "状态",
        dataIndex: "status",
        key: "status",
        width: 90,
        render: (value: UserStatus) =>
          value === "active" ? <Tag color="success">启用</Tag> : <Tag>禁用</Tag>,
      },
      {
        title: "类型",
        dataIndex: "isAdmin",
        key: "isAdmin",
        width: 110,
        render: (value: boolean) => (value ? "系统管理员" : "普通用户"),
      },
      {
        title: "最近登录",
        dataIndex: "lastLoginAt",
        key: "lastLoginAt",
        width: 170,
        render: formatDate,
      },
      ...PERMISSION_TABLES.map((tableName) => ({
        title: `${businessTableDisplayName(tableName)}权限`,
        key: `permission-${tableName}`,
        width: 168,
        render: (_: unknown, record: ManagedUser) => {
          const matrix = matrices[record.id];
          if (matrix?.implicitAdmin) return permissionLabels.admin;
          const permission = matrix?.permissions.find((item) => item.tableName === tableName)?.permission;
          return permission ? permissionLabels[permission] : "未授权";
        },
      })),
      {
        title: "创建时间",
        dataIndex: "createdAt",
        key: "createdAt",
        width: 170,
        render: formatDate,
      },
      {
        title: "操作",
        key: "actions",
        fixed: "right",
        width: 350,
        render: (_, record) => {
          const isSelf = record.id === currentUser?.id;
          return (
            <Space size={4}>
              <Button
                icon={<EditOutlined />}
                size="small"
                onClick={() => openEdit(record)}
              >
                编辑
              </Button>
              <Tooltip title={record.isAdmin ? "系统管理员默认拥有全部数据表权限" : undefined}>
                <Button
                  aria-label={`设置 ${record.displayName} 权限`}
                  disabled={record.isAdmin}
                  icon={<KeyOutlined />}
                  size="small"
                  onClick={() => openPermissions(record)}
                />
              </Tooltip>
              <Tooltip title={isSelf ? "不能禁用自己的账号" : undefined}>
                <Button
                  danger={record.status === "active"}
                  disabled={isSelf}
                  icon={<PoweroffOutlined />}
                  size="small"
                  onClick={() => changeStatus(record)}
                >
                  {record.status === "active" ? "禁用" : "启用"}
                </Button>
              </Tooltip>
              <Tooltip title={isSelf ? "请使用修改密码功能" : undefined}>
                <Button
                  aria-label={`重置 ${record.displayName} 密码`}
                  disabled={isSelf}
                  icon={<LockOutlined />}
                  size="small"
                  onClick={() => setResetting(record)}
                />
              </Tooltip>
              <Tooltip title={isSelf ? "不能删除自己的账号" : record.isAdmin ? "系统管理员账号不能删除" : undefined}>
                <Button
                  aria-label={`删除 ${record.displayName}`}
                  danger
                  disabled={isSelf || record.isAdmin}
                  icon={<DeleteOutlined />}
                  size="small"
                  onClick={() => deleteUser(record)}
                >
                  删除
                </Button>
              </Tooltip>
            </Space>
          );
        },
      },
    ];

  const createUser = async (values: CreateUserValues): Promise<void> => {
    setSubmitting(true);
    try {
      await usersApi.create({
        username: values.username,
        displayName: values.displayName,
      });
      messageApi.success(`用户已创建，默认密码为 ${values.username}@itest`);
      setCreateOpen(false);
      await loadUsers();
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "用户创建失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const updateUser = async (values: EditUserValues): Promise<void> => {
    if (!editing) return;
    setSubmitting(true);
    try {
      await usersApi.update(editing.id, {
        displayName: values.displayName,
        status: values.status,
      });
      messageApi.success("用户信息已更新");
      setEditing(null);
      await loadUsers();
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "用户更新失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const resetPassword = async (): Promise<void> => {
    if (!resetting) return;
    setSubmitting(true);
    try {
      await usersApi.resetPassword(resetting.id);
      messageApi.success(`密码已恢复为 ${resetting.username}@itest，原登录会话已失效`);
      setResetting(null);
      await loadUsers();
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "密码重置失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const savePermissions = async (): Promise<void> => {
    if (!permissionTarget) return;
    setSubmitting(true);
    try {
      const matrix = await permissionsApi.replace(
        permissionTarget.id,
        permissionDraft.flatMap(({ tableId, permission }) => permission ? [{ tableId, permission }] : []),
      );
      setMatrices((current) => ({ ...current, [permissionTarget.id]: matrix }));
      messageApi.success("成员权限已更新");
      setPermissionTarget(null);
    } catch (error: unknown) {
      messageApi.error(errorMessage(error, "成员权限更新失败"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminRoute>
      {messageContext}
      {modalContext}
      <AdminShell
        title={pathname === "/admin/members" ? "成员与权限" : "用户管理"}
        description={pathname === "/admin/members"
          ? "管理内部成员账号、核心事实源与参编导入入口的访问权限"
          : "维护内部账号状态与默认登录凭据"}
        actions={
          <Button
            icon={<PlusOutlined />}
            type="primary"
            onClick={() => setCreateOpen(true)}
          >
            {pathname === "/admin/members" ? "新增成员" : "新增用户"}
          </Button>
        }
      >
        <section className="admin-toolbar" aria-label="用户筛选">
          <Space.Compact className="admin-user-search">
            <Input
              allowClear
              aria-label="搜索用户"
              placeholder="搜索姓名或用户名"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onPressEnter={() => setSearch(searchDraft.trim())}
            />
            <Button
              aria-label="执行搜索"
              icon={<SearchOutlined />}
              onClick={() => setSearch(searchDraft.trim())}
            />
          </Space.Compact>
          <Select
            allowClear
            aria-label="筛选用户状态"
            placeholder="全部状态"
            value={status}
            options={[
              { value: "active", label: "启用" },
              { value: "disabled", label: "禁用" },
            ]}
            onChange={(value: UserStatus | undefined) => setStatus(value)}
          />
          <Button icon={<ReloadOutlined />} onClick={() => void loadUsers()}>
            刷新
          </Button>
        </section>
        <section className="admin-surface" aria-label="用户列表">
          <Table<ManagedUser>
            columns={columns}
            dataSource={users}
            loading={loading}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
            rowKey="id"
            scroll={{ x: 1620 }}
          />
        </section>

        {createOpen ? <Modal
          destroyOnHidden
          footer={null}
          open
          title="新增用户"
          onCancel={() => setCreateOpen(false)}
        >
          <Alert
            className="admin-modal-alert"
            type="info"
            showIcon
            message="系统自动使用“登录账号@itest”作为默认密码，首次登录不强制改密。"
          />
          <Form<CreateUserValues>
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void createUser(values)}
          >
            <Form.Item label="用户名" name="username" rules={[{ required: true, message: "请输入用户名" }, { max: 64 }]}>
              <Input autoComplete="off" maxLength={64} />
            </Form.Item>
            <Form.Item label="姓名/显示名称" name="displayName" rules={[{ required: true, message: "请输入显示名称" }, { max: 100 }]}>
              <Input autoComplete="off" maxLength={100} />
            </Form.Item>
            <div className="admin-modal-actions">
              <Button onClick={() => setCreateOpen(false)}>取消</Button>
              <Button htmlType="submit" loading={submitting} type="primary">创建用户</Button>
            </div>
          </Form>
        </Modal> : null}

        {editing ? <Modal
          destroyOnHidden
          footer={null}
          open
          title="编辑用户"
          onCancel={() => setEditing(null)}
        >
          <Form<EditUserValues>
            initialValues={{
              username: editing.username,
              displayName: editing.displayName,
              isAdmin: editing.isAdmin ? "系统管理员" : "普通用户",
              status: editing.status,
            }}
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void updateUser(values)}
          >
            <Form.Item label="用户名" name="username"><Input readOnly /></Form.Item>
            <Form.Item label="用户类型" name="isAdmin"><Input readOnly /></Form.Item>
            <Form.Item label="显示名称" name="displayName" rules={[{ required: true, message: "请输入显示名称" }, { max: 100 }]}>
              <Input maxLength={100} />
            </Form.Item>
            <Form.Item label="状态" name="status" rules={[{ required: true }]}>
              <Select
                disabled={editing?.id === currentUser?.id}
                options={[
                  { value: "active", label: "启用" },
                  { value: "disabled", label: "禁用" },
                ]}
              />
            </Form.Item>
            <div className="admin-modal-actions">
              <Button onClick={() => setEditing(null)}>取消</Button>
              <Button htmlType="submit" loading={submitting} type="primary">保存</Button>
            </div>
          </Form>
        </Modal> : null}

        {resetting ? <Modal
          destroyOnHidden
          footer={null}
          open
          title={`重置密码${resetting ? `：${resetting.displayName}` : ""}`}
          onCancel={() => setResetting(null)}
        >
          <Alert
            className="admin-modal-alert"
            type="warning"
            showIcon
            message={`重置后密码恢复为 ${resetting.username}@itest，当前所有登录会话立即失效，首次登录不强制改密。`}
          />
          <div className="admin-modal-actions">
            <Button onClick={() => setResetting(null)}>取消</Button>
            <Button loading={submitting} type="primary" onClick={() => void resetPassword()}>确认重置</Button>
          </div>
        </Modal> : null}

        {permissionTarget ? <Modal
          destroyOnHidden
          footer={null}
          open
          title={`设置权限：${permissionTarget.displayName}`}
          onCancel={() => setPermissionTarget(null)}
        >
          <Alert
            className="admin-modal-alert"
            type="info"
            showIcon
            message="权限按物理表生效，对应的业务入口、直接 URL 和 API 使用同一权限。"
          />
          {permissionDraft
            .filter((item) => PERMISSION_TABLES.includes(item.tableName as typeof PERMISSION_TABLES[number]))
            .map((item) => (
              <Form.Item key={item.tableId} label={businessTableDisplayName(item.tableName)}>
                <Select<TablePermission>
                  allowClear
                  aria-label={`${businessTableDisplayName(item.tableName)}权限`}
                  placeholder="未授权"
                  value={item.permission}
                  options={TABLE_PERMISSIONS.map((permission) => ({
                    value: permission,
                    label: permissionLabels[permission],
                  }))}
                  onChange={(permission) => setPermissionDraft((current) =>
                    current.map((candidate) => candidate.tableId === item.tableId
                      ? { ...candidate, permission }
                      : candidate),
                  )}
                  onClear={() => setPermissionDraft((current) => current.map((candidate) =>
                    candidate.tableId === item.tableId ? { ...candidate, permission: null } : candidate,
                  ))}
                />
              </Form.Item>
            ))}
          <div className="admin-modal-actions">
            <Button onClick={() => setPermissionTarget(null)}>取消</Button>
            <Button loading={submitting} type="primary" onClick={() => void savePermissions()}>
              保存权限
            </Button>
          </div>
        </Modal> : null}
      </AdminShell>
    </AdminRoute>
  );
}
