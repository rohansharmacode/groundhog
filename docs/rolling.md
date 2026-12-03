# Rolling backtest

A rolling backtest runs one model on several cutoff dates. Each cutoff is one frozen run on one question set. All runs share one `rolling_id`.

Question sets are in `data/questions/<set>.jsonl`. All questions in a set have the same `as_of`. Sets: `2026-06-01-mixed`, `2026-09-01-mixed`, `2026-10-01-mixed` (20 questions each, real resolved Polymarket markets).

## POST /v1/rolling

Owner only (Bearer API key). Body:

    {"sets": ["2026-06-01-mixed", "2026-09-01-mixed"], "model": "claude-haiku-5-5"}

- `sets`: 1 to 10 distinct set ids. `model`: from the allow-list (default as for POST /v1/runs).
- `as_of` in the body gives 400 `as_of_not_allowed`. The server takes it from each set.
- The server checks all sets first. A bad set creates no run.
- It inserts the group row first, then creates one frozen run per set, attaching each run as it is made. A failure midway leaves a group that lists the runs made so far, never an orphan run.
- It creates one frozen run per set with `createRunFromSet`. Each run is billed as a normal run.

Response 201: `{"rolling_id": "roll_<uuid>", "run_ids": ["run_...", ...]}`. `run_ids` has the order of `sets`.

Errors: 401 `bad_api_key`; 400 `invalid_json`, `invalid_sets`, `duplicate_set`, `unknown_set`, `empty_set`, `as_of_not_allowed`, `invalid_model`.

## GET /v1/rolling/{id}

Owner only. Another account, or an unknown id, gives 404.

    {
      "rolling_id": "roll_...", "model": "...",
      "n_cutoffs": 3, "n_cutoffs_done": 2, "mean_excludes": 0, "complete": false, "contaminated": false,
      "cutoffs": [
        {"set_id": "...", "run_id": "...", "as_of": "...", "status": "done",
         "n_done": 20, "n_total": 20, "contaminated": false,
         "brier": 0.21, "brier_market": 0.18, "brier_agent_market_subset": 0.2, "n_market": 18},
        {"set_id": "...", "status": "pending", "n_done": 7, "n_total": 20, "brier": null, ...}
      ],
      "mean": {"brier": 0.21, "brier_market": 0.18, "brier_agent_market_subset": 0.2}
    }

Rules:
- A cutoff is `done` only when every question of its run is done. A `pending` cutoff has null scores. No partial score is shown.
- `mean` is the plain mean over `done` cutoffs only. It is null when no cutoff is done. Read `n_cutoffs_done` and `complete` before you use it as final.
- `contaminated` per cutoff is the run flag (model cutoff after `as_of`). The top flag is true when any cutoff is contaminated. Contaminated cutoffs stay listed and flagged but are left out of `mean`. `mean_excludes` is the count of done cutoffs left out.
- `brier_market` is the market Brier on the questions that have a market price. `brier_agent_market_subset` is the agent Brier on the same questions.

## GET /v1/sets

Public. `{"sets": [{"set_id": "2026-06-01-mixed", "as_of": "2026-06-01T00:00:00Z", "count": 20}, ...]}`, oldest `as_of` first. It never returns outcomes or prices.

## Storage

Additive migration in `db/schema.sql`: tables `rolling_groups (id, account_id, model, created_at)` and `rolling_runs (rolling_id, run_id, set_id, position)`. Both use `IF NOT EXISTS`.
