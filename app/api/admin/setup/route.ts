import { timingSafeEqual } from "node:crypto";
import { runSetup } from "../../../../lib/setup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function tokenOk(header: string | null, token: string): boolean {
  const m = /^Bearer\s+(.+)$/.exec(header ?? "");
  const a = Buffer.from(m?.[1] ?? "");
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** POST with Authorization: Bearer ADMIN_TOKEN. Idempotent. Returns ids only. 404 when ADMIN_TOKEN is unset. */
export async function POST(req: Request) {
  const token = process.env.ADMIN_TOKEN;
  if (!token) return new Response("Not found", { status: 404 });
  if (!tokenOk(req.headers.get("authorization"), token)) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ ok: true, ...(await runSetup()) });
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message.slice(0, 200) }, { status: 500 });
  }
}
