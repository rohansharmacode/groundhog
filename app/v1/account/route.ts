import { accountFromRequest, unauthorized } from "../../../lib/auth";
import { pgStore } from "../../../lib/db";
import type { AccountResponse } from "../../../lib/types";
import { hydrateEnvFromSettings } from "../../../lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Section 10: GET /v1/account. The UI polls this every 2 s while a question is paused_payment. */
export async function GET(req: Request) {
  await hydrateEnvFromSettings();
  const account = await accountFromRequest(req, pgStore);
  if (!account) return unauthorized();
  const body: AccountResponse = { balance: String(account.balance_cached), credit_account_id: account.creem_credit_account_id };
  return Response.json(body);
}
