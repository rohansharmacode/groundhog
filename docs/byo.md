# Bring your own agent

You run the model. Groundhog serves the frozen web and scores the forecasts. Each search and fetch costs credits. Forecast submission is free.

Examples: `examples/byo-agent.ts` (Node 20 or later, run with `npx tsx`) and `examples/byo_agent.py` (Python 3, standard library only).

## Flow

1. `POST /v1/runs` `{set_id, mode: "frozen", model}` returns the run (`id`, `as_of`). Use a model name from the allow-list.
2. `GET /v1/runs/{id}` lists `questions` (`question_id`, `text`).
3. `POST /v1/frozen/search` `{run_id, query, max_results (1 to 8), question_id?}` returns `{results, credits_charged, ...}`. A URL is not a query.
4. `POST /v1/frozen/fetch` `{run_id, urls (1 to 3), question_id?}` returns `{pages, credits_charged, ...}`.
5. `POST /v1/runs/{id}/forecasts` `{question_id, probability (0.01 to 0.99), rationale?}`.
6. `GET /v1/runs/{id}`: when every question is done, `score.brier_agent_all` is the Brier score. Lower is better. 0.25 equals always answering 0.5.

A 402 answer means the balance is empty. The body has a checkout link.

## Environment

| Variable | Use |
|---|---|
| `GROUNDHOG_API_KEY` | Groundhog key (`gh_...`) |
| `GROUNDHOG_URL` | Base URL. Default `http://localhost:3000` |
| `GROUNDHOG_SET` | Question set id |
| `GROUNDHOG_RUN_MODEL` | Model name for the run record. Default `claude-haiku-5-5` |
| `LLM_API_KEY` | Key of your model provider |
| `LLM_URL`, `LLM_MODEL` | Any OpenAI compatible chat completions endpoint and model |

Keys come from the environment only. Never put a key in a file.
