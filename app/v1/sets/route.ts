import { getSets } from "../../../lib/rolling";
import { pgRollingDeps } from "../../../lib/rolling-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** docs/rolling.md: GET /v1/sets. Public read. No outcomes, no prices. */
export async function GET(): Promise<Response> {
  try {
    return await getSets(pgRollingDeps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}
