# Groundhog API v2 (features A to D)

Contract for the UI. Backend only. All amounts and balances are strings or integers. Brier values are numbers (lower is better, 0.25 equals always 0.5).
Errors use `{"error": "<kind>", "code": "<code>"}`. Auth is `Authorization: Bearer gh_...` where a route says "auth".
Privacy rule: a public route (no key) never returns a run id, an account id, a key or a search query. A run is public only after its owner shares it (section D).

## A. Model choice and leaderboard

### POST /v1/runs (auth), changed
Body `{set_id, mode, model?}`. `model` is one of:

| model | note |
|---|---|
| `claude-haiku-5-5` | default when `model` is absent |
| `claude-sonnet-5-5` | |
| `claude-opus-5-5` | |

Any other value (also `null`, a number, or an unlisted id): 400 `{"error":"bad_request","code":"invalid_model","allowed":[...]}`.
When the server runs with the model stub, the run model is stored as `stub`. Stub runs never show on the leaderboard.
The check is in `lib/run-create.ts` (`createRunFromSet`), so the MCP tool `create_run` has the same allow-list: it takes an optional `model` and returns `{"error":"invalid_model"}` for other values.

### GET /v1/leaderboard?set=<set_id> (public, no key)
Counts only real runs: mode `frozen`, every question `done`, model in the allow-list, not `contaminated`. Stub runs are excluded.
```json
{
  "set_id": "2026-09-01-mixed",
  "models": [
    {
      "model": "claude-haiku-5-5",
      "runs": 3,
      "best":   {"share_id": "shr_<32 hex>", "brier": 0.182, "n": 40, "n_market": 35, "beat_market_count": 19, "brier_agent_market_subset": 0.17, "brier_market": 0.165, "finished_at": "2026-12-03T10:00:00Z"},
      "latest": {"share_id": null, "brier": 0.201, "n": 40, "n_market": 35, "beat_market_count": 17, "brier_agent_market_subset": 0.19, "brier_market": 0.165, "finished_at": "2026-12-03T12:00:00Z"}
    }
  ]
}
```
- `brier` is `brier_agent_all` over `n` questions. `brier_market` is over the `n_market` questions with a market price; compare it with `brier_agent_market_subset`, not with `brier`.
- `best` is the lowest `brier`. `latest` is the run created last. Models without a qualifying run are not listed. `models` is sorted by `best.brier`, lowest first.
- `finished_at` is the run creation time (`runs.created_at`).
- No run ids. `share_id` is set only when the owner shared that run; else null. Link a shared entry to `GET /v1/public/reports/{share_id}`.
- 400 `missing_set` without `set`, 400 `unknown_set` for a set that does not exist.

## B. Leak detector

A document is `before_cutoff` when its date is at or before the run `as_of`. The date is `published_at`; when that is missing or not a date, `acquired_at`. A document with no readable date is not before the cutoff (unknown counts as after).

### GET /v1/runs/{id}/questions/{qid}/sources (auth, run owner only)
```json
{
  "run_id": "run_<uuid>", "question_id": "q1", "as_of": "2026-09-01T00:00:00Z", "mode": "frozen",
  "sources": [
    {"url": "https://example.com/a", "title": "Title or null", "host": "example.com", "published_at": "2026-08-20T00:00:00Z",
     "acquired_at": "2026-08-21T00:00:00Z", "before_cutoff": true, "leaked": false, "dropped": false, "kind": "search", "query": "the search query or null"}
  ]
}
```
- One entry per served document row, in the order served. `kind` is `search` (a search hit) or `fetch` (a page read).
- `query` is the `web_search` query of the hosted runner. It is `null` for `fetch` rows and for bring-your-own calls.
- `leaked` is the stored audit flag (`acquired_at` after `as_of`). `dropped` is true for a frozen run leak: the model never saw it.
- 401 without a valid key. 404 for an odd id, an unknown run, a run of another account, or a question not in the run.

### GET /v1/leaks?set=<set_id>[&model=<model>] (public, no key)
Pairs one done frozen run with one done live run of the same model on the set. Both runs must have every question `done`. Stub runs are excluded.
Without `model`: the pair with the most recent live run. Each run of the pair is the latest done run of its mode for that model.
```json
{
  "set_id": "2026-09-01-mixed",
  "ready": true,
  "model": "claude-haiku-5-5",
  "frozen_share_id": null,
  "live_share_id": "shr_<32 hex>",
  "as_of": "2026-09-01T00:00:00Z",
  "questions": [
    {"question_id": "q1", "text": "...", "frozen_docs": 9, "frozen_post_cutoff": 0, "live_docs": 11, "live_post_cutoff": 4,
     "top_live_leaks": [{"url": "...", "title": "...", "host": "...", "published_at": "...", "acquired_at": "...", "times_served": 2}]}
  ],
  "totals": {"frozen_docs": 90, "frozen_post_cutoff": 0, "live_docs": 120, "live_post_cutoff": 37}
}
```
- No run ids. `frozen_share_id` and `live_share_id` are null unless the owner shared that run.
- `top_live_leaks`: at most 3 distinct URLs of the live run that are not before the cutoff. Sorted by `times_served`, then by the later date. No `query` field: this route is public.
- No pair yet: 200 `{"set_id": "...", "ready": false, "questions": []}`. The UI shows "needs a done frozen run and a done live run".
- 400 `missing_set`, `unknown_set`, `invalid_model`.

## C. Public API keys

### POST /v1/keys (public, no key)
No body needed. Rate limit: 5 keys per client IP per hour (counted per attempt, also failed ones).
Makes an account, a CREEM customer and a CREEM credit account (test mode, test-api.creem.io only), and credits 20 free test credits.
201:
```json
{"api_key": "gh_...", "account_id": "acc_<uuid>", "credit_account_id": "...", "balance": "20", "seeded": true}
```
- Order: CREEM customer and credit account (unfunded), then the local account row (balance 0, key hash), then the CREEM grant of 20 with idempotency key `seed:{account_id}`, then `balance_cached` from the CREEM balance. A funded credit account always has a local row and a key that the caller holds.
- Grant fails: still 201 with the key, `"balance": "0"`, `"seeded": false`. Run start refreshes `balance_cached` from CREEM (section 9 step 8), so a grant that CREEM applied late shows up then.
- The key is shown once. The server stores only its SHA-256 hash (as `lib/auth.ts`).
- 429 `{"error":"rate_limited","code":"too_many_keys","retry_after_s":3600}` with a `Retry-After` header.
- 503 `{"error":"unavailable","code":"creem_unavailable"}` when the customer or credit account cannot be made. No key, no local row, no credits.

## D. Shareable report (opt-in)

Runs are private. A run is public only after its owner shares it. A run id never gives public access.

### POST /v1/runs/{id}/share (auth, run owner only)
No body. Idempotent: a shared run keeps its first `share_id`.
200: `{"share_id": "shr_<32 hex>", "path": "/v1/public/reports/shr_<32 hex>"}`.
- `share_id` is 128 random bits, stored on the run (`runs.share_id`). It is not derived from the run id.
- 401 without a valid key. 404 for an odd id, an unknown run, or a run of another account.
- There is no unshare route in this version.

### GET /v1/public/reports/{share_id} (public, no key)
Body is `RunView` of `GET /v1/runs/{id}` with these changes:
- `run` has no `id` and no `account_id`. It has `share_id`.
- `questions[]` has no `queries`. `hosts`, `probability`, `docs_served`, `docs_leaked` stay.
- Same outcome rule: `outcome` is null and `score` is null until every question is `done`.
- Only `shr_<32 hex>` ids. A run id, an unknown share id, or an unshared run: 404 `not_found`.
- `Cache-Control: no-store`.
- UI share link: `<app>/r/<share_id>` (page owned by the UI thread) reads this route.

## Schema changes (db/schema.sql, applied by `pnpm db:migrate`)
- `runs.created_at timestamptz NOT NULL DEFAULT now()`.
- Table `key_requests (ip_hash text, created_at timestamptz)` for the rate limit. The IP is stored as a SHA-256 hash only.
- `runs.share_id text`, unique index. Null until shared.
