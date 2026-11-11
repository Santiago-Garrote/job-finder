import path from "node:path";
import type { NextConfig } from "next";

// One .env at the repo root, shared with the worker and drizzle-kit.
try {
  process.loadEnvFile(path.join(import.meta.dirname, "../../.env"));
} catch {
  // No .env: rely on the real environment (e.g. the home server's service config).
}

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  transpilePackages: ["@jf/core", "@jf/db", "@jf/cv", "@jf/discovery", "@jf/apply", "@jf/mail"],
  // Playwright launches browsers from node_modules paths, and the IMAP client and mail parser
  // pull Node-only dependencies; none of them should be bundled.
  serverExternalPackages: ["playwright", "playwright-core", "imapflow", "mailparser"],
  experimental: {
    // CV imports send PDFs through a server action.
    serverActions: { bodySizeLimit: "10mb" },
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
