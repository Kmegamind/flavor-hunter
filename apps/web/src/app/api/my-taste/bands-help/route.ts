/**
 * POST /api/my-taste/bands-help: retired with the All flavors screen (AC-05-29; issue 253). It answers 404 and logs
 * nothing (no `bands_help_opened`). The band code that called it is left in place, unused, until the owner approves
 * its deletion.
 */
export function POST() {
  return Response.json({ error: "not_found" }, { status: 404 });
}
