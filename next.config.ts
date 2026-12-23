import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The browser tests take the pictures for the docs, and Next's badge covers part of the page. Errors still show.
  ...(process.env.E2E ? { devIndicators: false as const } : {}),
  serverExternalPackages: ["pg", "pg-boss"],
  experimental: {
    // CSV imports go through a server action; files can be up to 20 MB
    serverActions: { bodySizeLimit: "21mb" },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
