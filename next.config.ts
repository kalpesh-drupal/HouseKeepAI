import type { NextConfig } from "next";
import path from "path";
import { APP_PORT } from "./src/lib/app-config";

// Pin this application to port 3006 (scripts also pass -p 3006).
process.env.PORT = process.env.PORT || String(APP_PORT);

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  serverExternalPackages: ["unpdf", "playwright"],
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [{ key: "Permissions-Policy", value: "camera=(self), microphone=()" }],
      },
    ];
  },
};

export default nextConfig;
