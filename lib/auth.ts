/** Section 10 auth: Authorization: Bearer gh_... The key is stored as a SHA-256 hex hash. */
import { createHash } from "node:crypto";
import type { MoneyStore } from "./db";
import type { AccountRow } from "./types";

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export async function accountFromRequest(req: Request, store: MoneyStore): Promise<AccountRow | null> {
  const m = /^Bearer\s+(gh_[A-Za-z0-9_-]+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  return store.getAccountByKeyHash(hashApiKey(m[1]));
}

export function unauthorized(): Response {
  return Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });
}
