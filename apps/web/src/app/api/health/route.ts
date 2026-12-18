import { connection } from "next/server";

/**
 * Hidden health check (not linked from the app). Shows which Supabase project this deployment
 * points at. Public values only: never add a key or any other secret here.
 */
export async function GET() {
  // Answer per request, so the value reflects the deployment's runtime env, not a prerender.
  await connection();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || null;

  return Response.json(
    { status: "ok", supabaseUrl },
    { headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } },
  );
}
