"use client";

import { Spin } from "antd";

export function AuthLoading() {
  return (
    <main className="auth-loading" aria-label="正在验证登录状态">
      <Spin size="large" />
    </main>
  );
}
