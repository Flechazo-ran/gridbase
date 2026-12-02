"use client";

import {
  ControlOutlined,
  DownOutlined,
  KeyOutlined,
  LockOutlined,
  LogoutOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Dropdown, Form, Input, Modal, Tag, message } from "antd";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useAuth } from "../auth/auth-context";
import { ApiClientError } from "../services/api-client";

const PASSWORD_MIN_LENGTH = 10;

interface ChangePasswordValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export function AccountMenu() {
  const router = useRouter();
  const { changePassword, logout, user } = useAuth();
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [messageApi, messageContext] = message.useMessage();

  if (!user) return null;

  const handleChangePassword = async (values: ChangePasswordValues): Promise<void> => {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      await changePassword(values.currentPassword, values.newPassword);
      setChangePasswordOpen(false);
      router.replace("/login");
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof ApiClientError ? error.message : "密码修改失败，请稍后重试",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await logout();
    } catch {
      void messageApi.error("退出请求失败，本地登录状态已清理");
    } finally {
      setLoggingOut(false);
      router.replace("/login");
    }
  };

  return (
    <>
      {messageContext}
      <Dropdown
        menu={{
          items: [
            { key: "change-password", icon: <KeyOutlined />, label: "修改密码" },
            ...(user.isAdmin ? [{ key: "system-settings", icon: <ControlOutlined />, label: "系统设置" }] : []),
            { type: "divider" },
            { key: "logout", danger: true, icon: <LogoutOutlined />, label: "退出登录" },
          ],
          onClick: ({ key }) => {
            if (key === "change-password") {
              setErrorMessage(null);
              setChangePasswordOpen(true);
            } else if (key === "system-settings") {
              router.push("/admin/members");
            } else if (key === "logout") {
              void handleLogout();
            }
          },
        }}
        placement="bottomRight"
        trigger={["click"]}
      >
        <Button
          aria-label={`当前账户：${user.displayName}`}
          className="workspace-account-trigger"
          loading={loggingOut}
          type="text"
        >
          <UserOutlined aria-hidden="true" />
          <span className="workspace-account-name">{user.displayName}</span>
          {user.isAdmin ? <Tag color="blue">管理员</Tag> : null}
          <DownOutlined className="workspace-account-chevron" aria-hidden="true" />
        </Button>
      </Dropdown>
      {changePasswordOpen ? (
        <Modal
          footer={null}
          open
          title="修改密码"
          width={440}
          onCancel={() => {
            if (!submitting) setChangePasswordOpen(false);
          }}
        >
          <Alert
            className="account-password-notice"
            showIcon
            type="info"
            message="修改成功后所有旧会话立即失效，需要重新登录。"
          />
          {errorMessage ? <Alert className="account-password-error" showIcon type="error" message={errorMessage} /> : null}
          <Form<ChangePasswordValues>
            layout="vertical"
            requiredMark={false}
            onFinish={(values) => void handleChangePassword(values)}
          >
            <Form.Item
              label="当前密码"
              name="currentPassword"
              rules={[{ required: true, message: "请输入当前密码" }]}
            >
              <Input.Password autoComplete="current-password" maxLength={128} prefix={<LockOutlined />} />
            </Form.Item>
            <Form.Item
              label="新密码"
              name="newPassword"
              rules={[
                { required: true, message: "请输入新密码" },
                { min: PASSWORD_MIN_LENGTH, message: `新密码至少 ${PASSWORD_MIN_LENGTH} 个字符` },
                { max: 128, message: "新密码不能超过 128 个字符" },
              ]}
            >
              <Input.Password autoComplete="new-password" maxLength={128} prefix={<LockOutlined />} />
            </Form.Item>
            <Form.Item
              dependencies={["newPassword"]}
              label="确认新密码"
              name="confirmPassword"
              rules={[
                { required: true, message: "请再次输入新密码" },
                ({ getFieldValue }) => ({
                  validator(_, value: string) {
                    return !value || value === getFieldValue("newPassword")
                      ? Promise.resolve()
                      : Promise.reject(new Error("两次输入的新密码不一致"));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" maxLength={128} prefix={<LockOutlined />} />
            </Form.Item>
            <div className="admin-modal-actions">
              <Button disabled={submitting} onClick={() => setChangePasswordOpen(false)}>取消</Button>
              <Button htmlType="submit" loading={submitting} type="primary">保存新密码</Button>
            </div>
          </Form>
        </Modal>
      ) : null}
    </>
  );
}
