# Phase 0 gates

Save fixtures in fixtures/ with secrets removed.

| Gate | Check | Pass | If it fails | Request | Status | Result |
|---|---|---|---|---|---|---|
| G1 | Time Machine search with `as_of` 2026-09-01 on a news query | 200 with results that carry `acquired_at` | 403: stop, give the `X-Request-Id` to the team at once. Meanwhile measure the `query_time` fallback | POST /v1/time-machine/search as_of 2026-09-01T00:00:00Z | 403 | FAIL. `Feature not enabled`, code `time_machine_not_enabled`. X-Request-Id 01a238f3-9c89-7053-a816-49a5b39043a3. Fallback `/v1/search` with `query_time` gives 200, 5 results with `acquired_at` all before 2026-09-01 (latest 2026-08-17). Fixtures: keenable-time-machine-search-403, keenable-search-query-time-fallback |
| G2 | Time Machine fetch of 3 news URLs at the same `as_of` | at least 2 of 3 `ok` | Report capture coverage. Ask Keenable which sources are deep | POST /v1/time-machine/fetch, 3 news URLs, same as_of | 403 | FAIL. Same 403, X-Request-Id 01a238f3-b0b4-75ce-a1ac-2e18935ad93c. No capture coverage measured. Fixture: keenable-time-machine-fetch-403 |
| G3 | Keenable balance and Time Machine billing | no 402 | A person tops up the balance | POST /v1/search (normal, billed) | 200 | PARTIAL. No 402. Balance 399.996 USD after 1 search ($0.004). Time Machine billing NOT TESTED (403) |
| G4 | CREEM sandbox: create or reuse | key saved, never printed | Retry after `Retry-After` | POST test-api.creem.io/v1/sandboxes | 201 | PASS. Store sto_6lIUDBOED8z3v9tEkB6ATz, expires 2026-12-09T22:50:37Z. Key saved to ~/.creem/sandbox.json (chmod 600), not printed |
| G5 | CREEM: customer, credit account, credit 10, debit 3, balance | balance `7` | Use a claimed test store. If still blocked, local ledger fed by `checkout.completed` | customer, account, credit 10, debit 3, GET balance | 200/201 | PASS. Credit accounts work in an unclaimed sandbox. Balance `7`. Fixtures: creem-cust, acct, credit, debit, bal |
| G6 | CREEM: debit 100 from a balance of 7 | record the exact status and body | No fail. The result fixes the error mapping in section 9 | debit 100 from balance 7 | 422 | PASS (recorded). `error.code` `insufficient_balance`, message `Insufficient balance: current 7, requested debit 100`. Balance stays `7`. Fixture: creem-debit100 |
| G7 | CREEM: product, checkout, pay with test card, webhook through `creem listen` | `checkout.completed` arrives, signature verifies, `metadata` round-trips | Fall back to polling the checkout status | POST products, checkouts, webhooks (no payment) | NOT RUN | Product, checkout (`checkout_url`, metadata echoed) and webhook created, all 200. Payment not made: needs a browser and `creem listen`, and the CLI is not installed. A person must pay at the `checkout_url` with 4111 1111 1111 1111 and run `creem listen`. Webhook wh_test_1EOmF01ee6BBJ8NRn3KU59 points to example.invalid |
| G8 | Polymarket: 5 closed markets with `end_date_min` after `as_of`, plus price history for one | data returns, outcome can be read | Curate the question set by hand (section 6) | GET gamma /markets closed=true end_date_min; GET clob /prices-history | 200 | PASS. 5 closed markets, winner is the outcome with price `1`. History returns 15 daily points. See differences |
| G9 | Anthropic: one tool-use call with the default model | 200 | Fix key or model id | none | NOT RUN | ANTHROPIC_API_KEY arrives 3 Dec 08:00 Helsinki |
| G10 | Deploy target: one request that sleeps 90 s | 200 | Run the app as one long-lived Node process on a VM | Azure VM Standard_D2als_v6 swedencentral, Node 22 http server with 90 s setTimeout, curl localhost:3000 | PASS (local) | HTTP 200 after 90 s, body "slept 90s". Public inbound port not tested (connector exposes no ports). VM torn down |

## Differences between live APIs and docs/CONTEXT.md

- Time Machine is not enabled for our org (403). The 403 body gives `code` `time_machine_not_enabled` and suggests `/v1/search` without `as_of`.
- Keenable search results have extra `description` and `mode` fields. `usage` has `sku` `search.pro`, `credits`, `paid`, `cost`, `balance`. It is not the `usage.items[]` shape of section 4.1.
- CREEM errors: `{"error":{"type","code","message","param","request_id"}}`, not `trace_id`, `status`, `message[]`. Use `error.code`. Debit over balance: 422 `insufficient_balance`.
- CREEM writes: credit and debit return 201 with `entries[]`. Customer and product return 200. Checkout field is `checkout_url`. Products return `write_result`.
- CREEM credit accounts work in an unclaimed sandbox (was UNVERIFIED). `moderation_id` is `null` and debit worked without it.
- Polymarket: `end_date_min` filters `endDate`, not `closedTime`. Two of 5 hits closed in March 2026, before `as_of`. Filter on `closedTime` after `as_of` in our code.
- Polymarket: `outcomes` and `outcomePrices` are JSON strings. Winner has price `"1"`. `closedTime` is `YYYY-MM-DD HH:MM:SS+00`, not RFC 3339.
- Polymarket `/prices-history`: a 46 day window at fidelity 1440 returns 400 `interval is too long`. 15 days works. `interval=max&fidelity=1440` works and gave 125 daily points. Window the calls.
- Gate rows: the Status column holds the HTTP code, or NOT RUN.
- Keenable usage: the live API returns `usage.cost.amount_decimal` (see `fixtures/keenable-search-query-time-fallback.json`), not `usage.total.amount_decimal`. Section 9 step 6 must read `usage.cost.amount_decimal`.
- CREEM reverse twice (checked 2026-12-03, test API, gate account): the second POST .../reverse with the same `transaction_id` returns 2xx and the same reversal transaction id. The balance changes once. A second reverse is not an error. `isAlreadyReversed` in lib/meter.ts also accepts a 4xx "already reversed", in case this changes.

## Phase 1 thin slice (local)

Run 2026-12-03 on local Postgres 16 and `next start`. Real Keenable and the real CREEM test API (test-api.creem.io). Model was the stub (`GROUNDHOG_MODEL_STUB=1`, run model "stub", so `contaminated` is true and the run is not a real model result).

| Step | Request | Status | Result |
|---|---|---|---|
| Seed | `pnpm demo:seed` (credit 3 on the test credit account) | ok | account acc_demo balance 3 |
| Account | `GET /v1/account` | 200 | `balance` "3" |
| Create run | `POST /v1/runs {set_id:"2026-09-01-mixed", mode:"frozen"}` | 200 | run with `as_of` 2026-09-01, model "stub" |
| Execute q001 | `POST /v1/runs/{id}/questions/q001/execute` | 200 | forecast 0.4. Keenable search used the `query_time` fallback (replay_store source "query_time"). One CREEM debit, `tool_calls` state settled, cost 0.004 USD |
| Execute q002, q003 | same | 200 | forecasts stored. Balance 3 to 0 after three questions. 9 documents served, 0 leaked |
| Execute q004 at balance 0 | same | 402 | `insufficient_credits`, `checkout_url` https://creem.io/test/checkout/... , question `paused_payment` |
| Score | seed to 17, execute q004 to q020 | 200 x17 | run `done`. `n_all` 20, `brier_agent_all` 0.26, `brier_market` 0.1015, `beat_market_count` 3, `docs_served` 60, `docs_leaked` 0, `credits_spent` 20, `keenable_cost_usd` 0.08 |
| Degraded flag | `GET /v1/runs/{id}` | 200 | `degraded` true (every search came from `query_time`) |

Notes: the score uses a fixed stub forecast of 0.4, so it shows the pipeline only. Not run: Time Machine (G1 returns 403 on this key, so every call fell back), a real model, the webhook top-up.

## Phase 1 thin slice (deployed)

Run 2026-12-03 01:42 UTC on https://groundhog-green.vercel.app/ (main 13f91db), set 2026-09-01-mixed, mode frozen, model claude-haiku-5-5, run run_3bf9d5b6-c4ca-4506-9627-8f871206be96.

| Check | Result |
| --- | --- |
| Real Claude forecasts | PASS: 9 of 20 done (q001 p=0.82 vs market 90%, q005 p=0.96 vs 72%, q008 p=0.04 vs 3%) |
| Keenable served docs | PASS: 125 docs over 23+ searches, 0 leaked |
| Credits count down | PASS: 30 to 1 in CREEM test mode |
| 402 at zero | PASS: "402 payment_required on q010. balance=1 required=2" |

First attempt (01:12 UTC, main 47ef3de) failed with 503 on q001, UI model claude-sonnet-4-5. Fix 13f91db: UI default model claude-haiku-5-5, UI retries 503, route logs the retry cause.

## G11 CREEM idempotency (test API)

Run 2026-12-03 from the container against test-api.creem.io only, on a fresh credit account `cca_2uCIf68oX46UhZ8RsiL3BL` (credit 10, key `g11_1796263686561:seed`, `req_d217466e86ca44b2861f`). Script: one Node file with fetch, key read from `~/.creem/sandbox.json`, never printed.

| Step | Request | Status | Request id | Result |
|---|---|---|---|---|
| Debit 1, key K1 | POST /debit | 201 | `req_37c5a006feb04764a480` | `cct_4fvnxJayyupuIcf6AikiRb` |
| Debit 1, same key K1 | POST /debit | 201 | `req_d353b19211234dca9aef` | same `cct_4fvnxJayyupuIcf6AikiRb` |
| Balance | GET /balance | 200 | `req_c38d4cfe65904fc9a160` | `9`: charged once |
| Debit 1, key K2 | POST /debit | 201 | `req_51deb5e4cbb54e199a6d` | `cct_3Qapvd3RTS10otKfDIdcUd` |
| Reverse K2 | POST /reverse | 201 | `req_d48a6b82386346cf9d4f` | `cct_RSkXvunMrQTqJNHz0jUkx`, `reversal_of` the K2 debit, CREEM sets key `rev_<K2>` |
| Balance | GET /balance | 200 | `req_fdedd76617e0472fa1ad` | `9` |
| Debit 1, key K2 again (after reverse) | POST /debit | 201 | `req_2a6ae788a4ab428f8dbd` | same `cct_3Qapvd3RTS10otKfDIdcUd`, no new charge |
| Balance | GET /balance | 200 | `req_fb79bbc09b1045cb91ad` | `9` |

PASS. A debit with a used key returns the first transaction with 201 and does not charge again. This is also true after that transaction is reversed: the replay returns the reversed debit and the balance does not change. So a call that must be charged again after a reverse needs a new key (the `:r2` key of section 9). A 201 on a debit does not prove a charge: compare the returned id with ids already reversed.

Second run, same day, account `cca_55O6utB4jsLqUyDFa1j9IR`: the debit replay after a reverse (`req_19f4eeccb0244d79befc`) returns a body equal to the first debit (`req_83a03bee8ba04a79861c`), with `reversal_of: null` and no field that marks it reversed. So the meter cannot see a reversed replay in the CREEM response. It leaves a `reversed` tombstone row for each reversed key and also checks the returned transaction id against its reversed rows (F4).
