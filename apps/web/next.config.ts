import type { NextConfig } from "next";
import path from "node:path";
import dotenv from "dotenv";

// Load root monorepo .env so Next.js API routes and NEXT_PUBLIC_* vars work seamlessly
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const nextConfig: NextConfig = {
  transpilePackages: ["@chirplet/protocol"],
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};

export default nextConfig;
