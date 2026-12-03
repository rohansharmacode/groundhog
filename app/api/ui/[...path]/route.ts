import { NextRequest, NextResponse } from "next/server";
import { hydrateEnvFromSettings } from "../../../../lib/settings";
import { isValidId } from "../../../../lib/guard";

// Same-origin proxy for the browser. Adds the server-side demo key. The key never reaches the client.
const ALLOWED = [/^account$/, /^runs$/, /^runs\/[\w-]+$/, /^runs\/[\w-]+\/questions\/[\w-]+\/execute$/, /^checkout$/, /^checkout\/confirm$/];
// v2 owner routes, each with its one method. Ids are checked with isValidId. Public v2 routes (sets, leaderboard, leaks, analytics, keys, public reports) are called on /v1 directly.
const V2: { re: RegExp; method: "GET" | "POST" }[] = [
  { re: /^runs\/([^/]+)\/share$/, method: "POST" },
  { re: /^rolling$/, method: "POST" },
  { re: /^rolling\/([^/]+)$/, method: "GET" },
];
function allowed(sub: string, method: string): boolean {
  if (ALLOWED.some((r) => r.test(sub))) return true;
  return V2.some(({ re, method: m }) => {
    const hit = re.exec(sub);
    return !!hit && m === method && hit.slice(1).every((id) => isValidId(id));
  });
}

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const sub = path.join("/");
  if (!allowed(sub, req.method)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await hydrateEnvFromSettings();
  const key = process.env.GROUNDHOG_DEMO_KEY;
  if (!key) return NextResponse.json({ error: "server_not_configured" }, { status: 500 });
  const url = new URL(`/v1/${sub}`, req.nextUrl.origin);
  const init: RequestInit = {
    method: req.method,
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  };
  if (req.method === "POST") init.body = await req.text();
  const res = await fetch(url, init);
  return new NextResponse(await res.text(), {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  });
}

export const GET = proxy;
export const POST = proxy;
