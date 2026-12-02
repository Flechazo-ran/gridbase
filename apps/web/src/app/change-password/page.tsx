"use client";

import { CheckOutlined, LockOutlined } from "@ant-design/icons";
import { Alert, Button, Form, Input, Typography } from "antd";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "../../auth/auth-context";
import { AuthLoading } from "../../components/auth-loading";
import { BrandIcon } from "../../components/brand-icon";
import { ApiClientError } from "../../services/api-client";

const PASSWORD_MIN_LENGTH = 10;

interface ChangePasswordValues {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export default function ChangePasswordPage() {
  const router = useRouter();
  const { changePassword, loading, user } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, router, user]);

  if (loading || !user) {
    return <AuthLoading />;
  }

  const handleSubmit = async (
    values: ChangePasswordValues,
  ): Promise<void> => {
    setSubmitting(true);
    setErrorMessage(null);
    try {
      await changePassword(values.currentPassword, values.newPassword);
      router.replace("/login");
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof ApiClientError
          ? error.message
          : "密码修改失败，请稍后重试",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-shell">
      <section className="auth-panel" aria-labelledby="change-password-title">
        <div className="auth-brand">
          <BrandIcon className="auth-brand-icon" />
          <Typography.Text>GridBase</Typography.Text>
        </div>
        <div className="auth-heading">
          <Typography.Title id="change-password-title" level={1}>
            修改密码
          </Typography.Title>
          <Typography.Paragraph type="secondary">
            新密码至少 {PASSWORD_MIN_LENGTH} 个字符，最长 128 个字符
          </Typography.Paragraph>
        </div>
        {errorMessage ? (
          <Alert type="error" showIcon message={errorMessage} />
        ) : null}
        <Form<ChangePasswordValues>
          layout="vertical"
          requiredMark={false}
          onFinish={(values) => void handleSubmit(values)}
        >
          <Form.Item
            label="当前密码"
            name="currentPassword"
            rules={[{ required: true, message: "请输入当前密码" }]}
          >
            <Input.Password
              autoComplete="current-password"
              maxLength={128}
              prefix={<LockOutlined />}
              size="large"
            />
          </Form.Item>
          <Form.Item
            label="新密码"
            name="newPassword"
            rules={[
              { required: true, message: "请输入新密码" },
              {
                min: PASSWORD_MIN_LENGTH,
                message: `新密码至少 ${PASSWORD_MIN_LENGTH} 个字符`,
              },
              { max: 128, message: "新密码不能超过 128 个字符" },
            ]}
          >
            <Input.Password
              autoComplete="new-password"
              maxLength={128}
              prefix={<LockOutlined />}
              size="large"
            />
          </Form.Item>
          <Form.Item
            dependencies={["newPassword"]}
            label="确认新密码"
            name="confirmPassword"
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator(_, value: string) {
                  if (!value || getFieldValue("newPassword") === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error("两次输入的新密码不一致"));
                },
              }),
            ]}
          >
            <Input.Password
              autoComplete="new-password"
              maxLength={128}
              prefix={<LockOutlined />}
              size="large"
            />
          </Form.Item>
          <Button
            block
            htmlType="submit"
            icon={<CheckOutlined />}
            loading={submitting}
            size="large"
            type="primary"
          >
            保存新密码
          </Button>
        </Form>
      </section>
    </main>
  );
}
