# Analytics contract

`GET /v1/analytics?set=<set_id>`. Public. No API key.

## Input rules

The route reads runs of the set that are done, frozen, not contaminated, not the stub, and with a model on the allow-list. Live runs and contaminated runs never count.

## Response

```
{
  "set_id": "2026-09-01-mixed",
  "calibration": {
    "models": [{ "model": "claude-haiku-5-5", "bins": [Bin x 10] }],
    "market": [Bin x 10]
  },
  "frontier": [{
    "model": "claude-haiku-5-5", "runs": 2, "questions": 40,
    "mean_brier": 0.18, "mean_credits_per_run": 31.5, "mean_credits_per_question": 1.6,
    "pareto": true
  }]
}
```

Bin: `{bin, lo, hi, count, mean_forecast, observed_frequency}`. Bin `i` holds forecasts from `i/10` up to `(i+1)/10`. The last bin includes 1. An empty bin keeps its place with `null` means.

- `calibration.models`: pooled forecasts of all runs of the model. A well calibrated model has `observed_frequency` close to `mean_forecast` in each bin.
- `calibration.market`: `market_prob_at_as_of` of each question, counted once per question that a counted run forecast. This is the baseline for the models.
- `frontier.mean_brier`: mean over runs of the run Brier. `mean_credits_per_run`: settled credits per run. `mean_credits_per_question`: credits divided by forecast questions.
- `pareto`: true when no other model has lower or equal cost and lower or equal Brier, with one of the two strictly lower.
- Rows are sorted by `mean_credits_per_run`, then `mean_brier`.

## Empty case

No qualifying run gives `{"set_id": ..., "calibration": {"models": [], "market": []}, "frontier": []}`. No fake data.

## Privacy

The body has no run id, share id, query, rationale or account data.

## Errors

`400 {"error":"bad_request","code":"missing_set"}` or `"unknown_set"`.
