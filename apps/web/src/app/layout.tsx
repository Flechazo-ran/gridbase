import type { Metadata } from "next";
import "@fontsource-variable/noto-sans-sc/wght.css";
import "antd/dist/reset.css";
import "./globals.css";

import { AppProviders } from "./providers";

export const metadata: Metadata = {
  title: "客户合同管理系统",
  description: "internal-multitable application scaffold",
  icons: {
    icon: [{ url: "/brand/app-icon.png", type: "image/png" }],
    shortcut: "/brand/app-icon.png",
    apple: "/brand/app-icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
