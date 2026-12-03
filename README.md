# Groundhog

Backtesting for AI agents. Groundhog serves the web frozen at a past date, asks questions that resolved after that date, scores the forecasts, and bills every call in prepaid credits.

Live: https://groundhog-green.vercel.app/

Built for the NS27 Arctic Express Ground Hack, 3 December 2026. Main track: Keenable x CREEM. Keenable is the frozen web. CREEM is the credit ledger and the checkout.

## The problem

An agent that searches the web cannot be backtested, because the web already holds the answers. Quants call this lookahead bias. Date filters on normal search engines do not fix it.

- arXiv 2602.00758: search with date filters leaked major post-cutoff content for 71% of questions on Google and 81% on DuckDuckGo. Leaked pages made the forecasts look better: Brier 0.10 with leaks against 0.24 with leak-free documents. (Saved excerpts and URL: [docs/context/arxiv-2602.00758.md](docs/context/arxiv-2602.00758.md).)
- FutureSearch, "Bench to the Future", arXiv 2506.21558: forecasting on a private frozen corpus with a fixed question list. This is the pastcasting method that Groundhog offers as a service.

## How it works

```
 agent or hosted runner
        |  Bearer gh_...
        v
 Groundhog API (Next.js, Postgres)
   |-- meter: reserve credit  --------------> CREEM credit ledger (test mode)
   |        (402 + checkout_url if balance 0)        ^
   |                                                 | checkout.completed webhook tops up
   |-- search / fetch at as_of ---------------> Keenable Time Machine
   |        (fallback: /v1/search with query_time)
   |-- leak audit: every served doc is dated, those after as_of are counted
   |-- forecast p in [0,1] stored, outcomes hidden
   v
 score: Brier agent vs Brier market (Polymarket price at as_of), docs_served, docs_leaked, credits_spent
```

- A run has a question set and an `as_of`. Mode `frozen` reads the web as of `as_of`. Mode `live` is the control run: same questions, same model, same tools, today's web.
- Every search or page read costs 1 credit. The ledger debit happens before the call. If the call fails, the debit is reversed.
- At balance 0 the API answers `402 insufficient_credits` with a CREEM checkout link. After payment the webhook credits the account and the saved question resumes.
- Questions are binary, were open at `as_of`, and resolved later (closed Polymarket markets). The market price at `as_of` is the baseline.
- A contamination guard marks a run `contaminated` when `as_of` is not after the model training cutoff (`lib/guard.ts`).

## API

All routes need `Authorization: Bearer gh_...`, except the webhook.

| Route | Purpose |
|---|---|
| `POST /v1/runs` `{set_id, mode, model}` | Create a run. `mode` is `frozen` or `live`. `as_of` comes from the set. Returns the run with `as_of` and `contaminated` |
| `POST /v1/runs/{id}/questions/{qid}/execute` | Hosted runner answers one question. 200 with the forecast, or 402 with `checkout_url` |
| `POST /v1/frozen/search` `{run_id, query, max_results}` | Bring your own agent: frozen search. Keenable-shaped results plus `credits_charged`, or 402 |
| `POST /v1/frozen/fetch` `{run_id, urls}` | Bring your own agent: frozen page read. Same shape, or 402 |
| `POST /v1/runs/{id}/forecasts` `{question_id, probability}` | Bring your own agent: submit a forecast |
| `GET /v1/runs/{id}` | Status per question, score card, audit counts, `degraded` flag. Outcomes stay hidden until every question is `done` |
| `GET /v1/account` | `{balance, credit_account_id}` |
| `POST /v1/checkout` `{pack_id, run_id}` | Returns `{checkout_url}` for a CREEM test checkout |
| `POST /api/webhooks/creem` | CREEM webhook (`checkout.completed`). The signature is verified. No bearer key |

Score card fields: `n_all`, `brier_agent_all`, `n_market`, `brier_agent_market_subset`, `brier_market`, `beat_market_count`, `docs_served`, `docs_leaked`, `credits_spent`, `keenable_cost_usd`. Brier is the mean of `(p - outcome)^2`. Lower is better. 0.25 equals always answering 0.5.

## Run it

```
pnpm install
cp .env.example .env.local     # fill in the values, never commit them
pnpm db:migrate
pnpm demo:seed                 # CREEM test store, demo account, credits
pnpm dev
pnpm demo:preflight            # PASS or FAIL per check
pnpm tsc --noEmit && pnpm vitest run
```

`pnpm demo:preflight` checks that the env vars are set (names only, values are never printed), the database answers, the question set loads (20 questions), the CREEM test balance is readable, and Keenable search returns. It makes one live Keenable search (about 0.004 USD). It talks to test-api.creem.io only.

## Gate results (from GATES.md)

| Gate | Result |
|---|---|
| G1 Time Machine search | FAIL. 403 `time_machine_not_enabled`. Our Keenable org does not have Time Machine |
| G2 Time Machine fetch | FAIL. Same 403. No capture coverage was measured |
| G3 Keenable billing | PARTIAL. No 402. One search cost 0.004 USD. Time Machine billing not tested |
| G4 CREEM sandbox | PASS. Created by an agent with no account |
| G5 CREEM credit 10, debit 3 | PASS. Balance 7 |
| G6 CREEM debit over balance | PASS. 422 `insufficient_balance`, balance unchanged |
| G7 CREEM paid checkout and webhook | NOT RUN. Checkout and webhook were created. Nobody paid at the checkout link in the gate run |
| G8 Polymarket | PASS. Closed markets and price history read |
| G9 Anthropic tool call | NOT RUN in the gate pass. Later runs on the deployed URL used claude-haiku-5-5 |
| G10 Long request | PASS (local only). A 90 s request returned 200. Public deploy path not tested |

### Honest status of "frozen"

Time Machine is not enabled for our key (G1, G2). So the product runs in a degraded mode: search uses the normal Keenable `/v1/search` with `query_time` set to `as_of`. In the gate test, all 5 results had `acquired_at` before the cutoff (latest 2026-08-17). That bounds search results by Keenable's own timestamps. It is weaker than Time Machine, and page fetch in this mode reads the current page, not a capture from `as_of`. The run view shows a `degraded` flag when every search came from the fallback. The leak audit (`docs_served`, `docs_leaked`) is the check to read. The code calls Time Machine first and falls back on the 403, so a run uses the real Time Machine when the org gets access. We did not test that path against the real API.

### Deployed thin slice (2026-12-03)

Run on the live URL with claude-haiku-5-5, set `2026-09-01-mixed`, mode frozen. 9 of 20 questions were done when we stopped. Keenable served 125 documents over 23 or more searches, 0 leaked. Credits went from 30 to 1 in CREEM test mode. Then the API answered `402 payment_required` as designed. Not run end to end on the deployed URL: a CREEM test payment with the webhook, and a control run. We do not report a frozen against control Brier gap, because we have not measured one.

## Unit economics

Only measured numbers. Sources: GATES.md (Phase 1 thin slice) and `lib/creem.ts`.

| Item | Value | Basis |
|---|---|---|
| Keenable cost per search | 0.004 USD | G3, `usage.cost` of a real search call. Cost of a page read is not measured |
| Credit price | 0.010 USD | Pack `pack_1k`: 1,000 credits for 10.00 USD (the only pack in the code) |
| Gross margin per credit | 60% | (0.010 - 0.004) / 0.010, before model tokens and payment fees |
| Credits per question, stub model | 1 | Local run, 20 questions, 20 credits, 0.08 USD Keenable cost. A stub makes one search, so this is a floor |
| Credits per question, real model (estimate) | about 3.22 | Deployed run: 29 credits / 9 done questions = 3.22. The count includes part of one unfinished question, so treat it as rough |
| Price of a 100-question backtest (estimate) | about 3.22 USD | 100 x 3.22 credits x 0.010 USD = 3.22 USD. Keenable cost about 1.29 USD (322 credits x 0.004 USD), if every credit costs as much as a search |

Not included: Anthropic model tokens, CREEM fees. We have not measured either. The 10,000-credit pack in the plan is not built.

## Limits

- Small sample. The set has 20 questions. It shows the method. It does not rank models.
- Time Machine is off for our key, so frozen means the `query_time` fallback today (see above).
- We trust Keenable timestamps (`acquired_at`, `published_at`). A page with a wrong or missing date can still leak. A missing `published_at` is not counted as a leak by itself.
- Capture coverage of Time Machine at `as_of` is not measured (G2 failed).
- The model may know the answer from training. The contamination guard labels runs where `as_of` is not after the model cutoff. The cutoff table is in `lib/guard.ts`.
- The market baseline comes from Polymarket read-only data. No trade is placed. Prediction-market hosts are blocked for the agent.
- CREEM runs in test mode only. No live payment is possible. The sandbox store expires 2026-12-09.
- G7 (a paid checkout and the webhook round trip) was not completed in the gate run.

## Backtest fleet on boat

A backtest is questions x models x cutoff sets. The hosted app runs it one question after another. The fleet runs the same backtest on many [boat](https://boat.dev) sandboxes that are cloned from one prepared sandbox. boat is the real compute: every phase runs inside boat VMs.

What `pnpm fleet:bench` does (`fleet/bench.ts`, boat REST API only, `fleet/boat.ts`):

1. Prepare, one time: start a source sandbox, upload `git archive HEAD` (without `docs/`), run `pnpm install --frozen-lockfile`, save it as the saved snapshot `groundhog-fleet-<timestamp>`.
2. Baseline A: one sandbox from the snapshot runs the whole workload with concurrency 1. This is how the hosted app runs a backtest today.
3. Baseline B: one sandbox from the snapshot runs the whole workload with concurrency C (default 8). This is the honest comparison: plain async concurrency on one VM.
4. Fleet: F sandboxes from the snapshot (default 30, at most 25 starts per minute), the workload split evenly, concurrency C on each VM.

Each VM runs `fleet/worker.ts`. It calls the real `executeQuestion` of `lib/runner.ts` in frozen mode with the real Keenable adapter and the real Anthropic model (`GROUNDHOG_MODEL_STUB=1` selects the stub model). The bench measures time to all-ready, workload wall clock, end-to-end wall clock with the starts, VM-seconds, boat cost at the list price (default type 0.036 USD/h), model cost, Keenable cost, failures, and Brier per model per cutoff. It writes `fleet/results/<timestamp>.json` and `.md`. A stub-model run gets `-stub` in the file name and is labeled stub in every table.

Rerun with one command (needs `BOAT_API_KEY` or `~/.config/groundhog/boat_key`, `KEENABLE_API_KEY`, `ANTHROPIC_API_KEY`):

```
pnpm fleet:bench                                   # 60 questions x claude-haiku-5-5, baselines A and B, fleet of 30
pnpm fleet:bench --stub-model --fleet-size 3 --limit-per-set 2   # plumbing check, no model key needed
```

Flags: `--models`, `--sets`, `--limit-per-set`, `--fleet-size`, `--concurrency`, `--skip-baseline`, `--only prepare|baseline|fleet`, `--snapshot <name>` (reuse a kept snapshot), `--stub-model`, `--keep`, `--type`, `--starts-per-minute`. Behind an HTTPS proxy, set `NODE_USE_ENV_PROXY=1`.

Safety: the API keys go to the worker only as per-command env, which boat does not save, and never to a sandbox disk, so the snapshot holds no secret. The boat key is redacted from all logs and results. Creates send an `Idempotency-Key`, 429 and 503 answers are retried after `Retry-After`, and every sandbox and the saved snapshot are deleted at the end, also on Ctrl-C (`--keep` keeps the snapshot). The bench checks `GET /sandboxes` and `GET /saved-snapshots` after cleanup and writes the result.

Honest speedups: a speedup is shown only when every compared phase has 0 item errors and 0 failed VMs. Otherwise the results say "not comparable" with the error counts, so fast failures can not look like a gain. Rate limits: a full fleet makes up to 240 model calls at once (30 VMs x concurrency 8). The worker lets the Anthropic SDK retry each call up to 6 times (it honors `retry-after` on 429), and retries an item up to 5 times with a backoff of 5 s to 60 s plus jitter. If the account limit is still too low, lower `--concurrency`.

Outside billing: the fleet bench does not use CREEM credits. The worker uses a pass-through meter and an in-memory database, so no credit is reserved or debited. Keenable and model calls are real and cost real money, and the results show those costs.

Measured so far: stub model only, 6 items (2 per cutoff set), fleet of 3, three runs on 2026-12-03 (`fleet/results/*-stub.md`). Prepare took 23 s to 61 s; the saved snapshot is most of it (16 s to 54 s), pnpm install 3 s to 7 s. A sandbox from the snapshot was ready in 2.7 s to 4.5 s. Last run (`20261203-043222-stub.md`): end-to-end baseline A 10.6 s, baseline B 9.6 s, fleet 10.9 s. A stub question takes 0.2 s to 1.6 s, and each sandbox adds about 5 s to 8 s of fixed overhead (slice upload, tsx start, polling), so a stub run shows no speedup. It proves the plumbing and the cleanup. The real-model run is not done yet: it needs `ANTHROPIC_API_KEY`.

## Video

The video is not part of this repo yet. The team will label every replayed part in the video.

## Files

- [HANDOFF.md](HANDOFF.md), [STATUS.md](STATUS.md), [GATES.md](GATES.md)
- [docs/QA.md](docs/QA.md): likely judge questions
- `lib/keenable.ts`: the only Keenable caller. `lib/creem.ts`: the only CREEM caller
