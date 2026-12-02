"use client";

import "@ant-design/v5-patch-for-react-19";
import { ConfigProvider } from "antd";
import type { PropsWithChildren } from "react";

import { AuthProvider } from "../auth/auth-context";

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <ConfigProvider
      theme={{
        token: {
          borderRadius: 6,
          colorBgLayout: "#f5f6fa",
          colorBorder: "#e2e5ec",
          colorError: "#cf4d56",
          colorInfo: "#5b5ce2",
          colorLink: "#4f51cf",
          colorPrimary: "#5b5ce2",
          colorSuccess: "#218a68",
          colorText: "#202434",
          colorTextSecondary: "#687086",
          colorWarning: "#b87916",
          controlHeight: 32,
          fontFamily: "var(--font-sans)",
          fontSize: 13,
          fontSizeLG: 15,
          fontSizeSM: 12,
          fontSizeXL: 18,
          fontWeightStrong: 600,
          lineHeight: 1.45,
        },
      }}
    >
      <AuthProvider>{children}</AuthProvider>
    </ConfigProvider>
  );
}
