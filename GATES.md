# Phase 0 gates

Save fixtures in fixtures/ with secrets removed.

| Gate | Check | Pass | If it fails | Request | Status | Result |
|---|---|---|---|---|---|---|
| G1 | Time Machine search with `as_of` 2026-09-01 on a news query | 200 with results that carry `acquired_at` | 403: stop, give the `X-Request-Id` to the team at once. Meanwhile measure the `query_time` fallback | | | |
| G2 | Time Machine fetch of 3 news URLs at the same `as_of` | at least 2 of 3 `ok` | Report capture coverage. Ask Keenable which sources are deep | | | |
| G3 | Keenable balance and Time Machine billing | no 402 | A person tops up the balance | | | |
| G4 | CREEM sandbox: create or reuse | key saved, never printed | Retry after `Retry-After` | | | |
| G5 | CREEM: customer, credit account, credit 10, debit 3, balance | balance `7` | Use a claimed test store. If still blocked, local ledger fed by `checkout.completed` | | | |
| G6 | CREEM: debit 100 from a balance of 7 | record the exact status and body | No fail. The result fixes the error mapping in section 9 | | | |
| G7 | CREEM: product, checkout, pay with test card, webhook through `creem listen` | `checkout.completed` arrives, signature verifies, `metadata` round-trips | Fall back to polling the checkout status | | | |
| G8 | Polymarket: 5 closed markets with `end_date_min` after `as_of`, plus price history for one | data returns, outcome can be read | Curate the question set by hand (section 6) | | | |
| G9 | Anthropic: one tool-use call with the default model | 200 | Fix key or model id | | | |
| G10 | Deploy target: one request that sleeps 90 s | 200 | Run the app as one long-lived Node process on a VM | | | |

## Differences between live APIs and docs/CONTEXT.md

- none yet
