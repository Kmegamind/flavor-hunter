import path from "node:path";

import type { NextConfig } from "next";

// The repo root: the engine reads shared seed data from data/seed/ (e.g. the ingredient lexicon behind the
// eligibility rules), so the bundler must resolve files above apps/web. Both roots must agree.
const repoRoot = path.join(__dirname, "../..");

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
