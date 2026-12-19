import path from "node:path";
import type { NextConfig } from "next";

// The repository root: the engine imports shared seed data from data/seed/ (e.g. the ingredient lexicon behind the
// eligibility rules), which lies outside apps/web, so the bundler and output tracing must see the whole repository.
const REPO_ROOT = path.join(__dirname, "../..");

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingRoot: REPO_ROOT,
  turbopack: {
    root: REPO_ROOT,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
