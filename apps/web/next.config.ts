import type { NextConfig } from "next";
import { resolve } from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  output: "standalone",
  outputFileTracingRoot: resolve(__dirname, "../.."),
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@internal-multitable/shared"],
  async rewrites() {
    const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3101";
    return [
      {
        source: "/api/:path*",
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
