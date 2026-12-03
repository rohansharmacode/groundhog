/** Section 10: POST /v1/checkout {pack_id, run_id?} returns {checkout_url}. */
import { findPack } from "./creem";
import { isValidId } from "./guard";
import type { CheckoutResponse } from "./types";

export interface CheckoutDeps {
  /** Section 10 auth. Null means 401. */
  authenticate(req: Request): Promise<{ id: string } | null>;
  getRun(runId: string): Promise<{ account_id: string } | null>;
  createCheckout(packId: string, runId: string | null, accountId: string): Promise<CheckoutResponse>;
}

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });

export async function postCheckout(req: Request, deps: CheckoutDeps): Promise<Response> {
  const account = await deps.authenticate(req);
  if (!account) return Response.json({ error: "unauthorized", code: "bad_api_key" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { pack_id?: unknown; run_id?: unknown } | null;
  const packId = typeof body?.pack_id === "string" ? body.pack_id : "";
  if (!findPack(packId)) return Response.json({ error: "bad_request", code: "unknown_pack" }, { status: 400 });
  // run_id is optional. When it is set, it must be a run of the caller: else 404, with no checkout made.
  let runId: string | null = null;
  if (body?.run_id !== undefined && body?.run_id !== null) {
    if (typeof body.run_id !== "string") return Response.json({ error: "bad_request", code: "invalid_run_id" }, { status: 400 });
    if (!isValidId(body.run_id)) return notFound();
    const run = await deps.getRun(body.run_id);
    if (!run || run.account_id !== account.id) return notFound();
    runId = body.run_id;
  }
  try {
    return Response.json(await deps.createCheckout(packId, runId, account.id));
  } catch {
    return Response.json({ error: "retryable_error", code: "checkout_failed", retryable: true }, { status: 503 });
  }
}
