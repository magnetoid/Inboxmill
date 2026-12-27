import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Next keeps a header set here over the one a route sets itself. So what other sites load (the script, its API, landing
  // pages, media) and what has its own rules (/p, /m, /a) gets only the first. HTTPS-only is in proxy.ts.
  headers: () => [
    { source: "/:path*", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }] },
    {
      source: "/((?!(?:p|m|a|api/site)/|s\\.js$|inboxmill-sw\\.js$).*)",
      headers: [
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
      ],
    },
  ],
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
