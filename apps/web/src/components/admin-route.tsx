"use client";

import { LockOutlined } from "@ant-design/icons";
import { Button, Result } from "antd";
import { useRouter } from "next/navigation";
import { useEffect, type PropsWithChildren } from "react";

import { useAuth } from "../auth/auth-context";
import { AuthLoading } from "./auth-loading";

export function AdminRoute({ children }: PropsWithChildren) {
  const router = useRouter();
  const { loading, user } = useAuth();

  useEffect(() => {
    if (!loading && !user) {
      router.replace("/login");
    }
  }, [loading, router, user]);

  if (loading || !user) {
    return <AuthLoading />;
  }
  if (!user.isAdmin) {
    return (
      <main className="admin-access-denied">
        <Result
          status="403"
          icon={<LockOutlined />}
          title="无管理员权限"
          subTitle="当前账号不能访问系统管理功能。"
          extra={
            <Button type="primary" onClick={() => router.replace("/")}>
              返回工作台
            </Button>
          }
        />
      </main>
    );
  }
  return children;
}
