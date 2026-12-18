import { connection } from "next/server";

import { isHttpUrl, readVar } from "../../../lib/supabase-browser";

/**
 * Hidden health check (not linked from the app). Shows which Supabase project this deployment
 * points at. Public values only: never add a key or any other secret here.
 */
export async function GET() {
  // Answer per request instead of prerendering at build time.
  await connection();

  // Looked up by name through readVar (not `process.env.NEXT_PUBLIC_...` written out), so Next.js
  // does not inline the build-time value: this shows the same value the server clients read.
  const url = readVar(process.env, "NEXT_PUBLIC_SUPABASE_URL");
  const supabaseUrl = url && isHttpUrl(url) ? url : null;

  return Response.json(
    { status: "ok", supabaseUrl },
    { headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } },
  );
}
