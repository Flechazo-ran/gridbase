"use client";

import {
  LockOutlined,
  LoginOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, Button, Form, Input, Typography } from "antd";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "../../auth/auth-context";
import { AuthLoading } from "../../components/auth-loading";
import { BrandIcon } from "../../components/brand-icon";
import { ApiClientError } from "../../services/api-client";

interface LoginValues {
  username: string;
  password: string;
}

export default function LoginPage() {
  const router = useRouter();
  const { loading, login, user } = useAuth();
  const [form] = Form.useForm<LoginValues>();
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      router.replace("/");
    }
  }, [loading, router, user]);

  if (loading || user) {
    return <AuthLoading />;
  }

  const handleSubmit = async (values: LoginValues): Promise<void> => {
    if (submitting) {
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await login(values.username, values.password);
      router.replace("/");
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof ApiClientError ? error.message : "登录失败，请稍后重试",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="login-shell">
      <section className="login-brand-panel" aria-label="系统介绍">
        <div className="login-brand-panel-content">
          <div className="login-brand-lockup">
            <BrandIcon className="login-brand-icon" />
            <Typography.Text strong>客户合同管理系统</Typography.Text>
          </div>
          <div className="login-brand-copy">
            <p className="login-brand-eyebrow">内部业务数据管理平台</p>
            <p className="login-brand-description">
              集中管理客户合同、标准信息与单位业务数据，支持团队协同处理日常工作。
            </p>
            <ul className="login-brand-topics" aria-label="系统业务范围">
              <li>合同管理</li>
              <li>客户管理</li>
              <li>标准管理</li>
              <li>数据协同</li>
            </ul>
          </div>
          <div className="login-grid-ornament" aria-hidden="true">
            <div className="login-grid-ornament-head">
              <span />
              <span />
              <span />
              <span />
            </div>
            <div className="login-grid-ornament-row">
              <span />
              <span />
              <span />
              <span />
            </div>
            <div className="login-grid-ornament-row">
              <span />
              <span />
              <span />
              <span />
            </div>
            <div className="login-grid-ornament-row">
              <span />
              <span />
              <span />
              <span />
            </div>
            <div className="login-grid-ornament-row">
              <span />
              <span />
              <span />
              <span />
            </div>
          </div>
        </div>
      </section>
      <section className="login-form-area" aria-labelledby="login-title">
        <div className="login-form-panel">
          <div className="login-heading">
            <Typography.Title id="login-title" level={1}>
              欢迎登录
            </Typography.Title>
            <Typography.Paragraph>
              请输入账号信息进入系统
            </Typography.Paragraph>
          </div>
          <div className="login-error-region" aria-live="polite">
            {errorMessage ? (
              <Alert type="error" showIcon message={errorMessage} />
            ) : null}
          </div>
          <Form<LoginValues>
            form={form}
            layout="vertical"
            name="login"
            requiredMark={false}
            onFinish={(values) => void handleSubmit(values)}
          >
            <Form.Item
              label="用户名"
              name="username"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input
                autoComplete="username"
                autoFocus
                maxLength={64}
                name="username"
                prefix={<UserOutlined />}
                size="large"
              />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password
                autoComplete="current-password"
                maxLength={128}
                name="password"
                onPressEnter={(event) => {
                  event.preventDefault();
                  form.submit();
                }}
                prefix={<LockOutlined />}
                size="large"
              />
            </Form.Item>
            <Button
              block
              disabled={submitting}
              htmlType="submit"
              icon={<LoginOutlined />}
              loading={submitting}
              size="large"
              type="primary"
            >
              登录
            </Button>
          </Form>
        </div>
      </section>
    </main>
  );
}
