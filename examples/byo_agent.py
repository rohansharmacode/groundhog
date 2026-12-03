"""Minimal bring-your-own agent (docs/byo.md). Python 3, standard library only.

Run: python3 examples/byo_agent.py
Needs GROUNDHOG_API_KEY, GROUNDHOG_SET, LLM_API_KEY, LLM_URL, LLM_MODEL in the environment.
LLM_URL is any OpenAI compatible chat completions endpoint. No key is stored in this file.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request


def env(k, d=None):
    v = os.environ.get(k, d)
    if not v:
        sys.exit(f"Set {k}")
    return v


BASE = env("GROUNDHOG_URL", "http://localhost:3000").rstrip("/")
GH_KEY = env("GROUNDHOG_API_KEY")


def call(url, key, body=None):
    req = urllib.request.Request(
        url,
        data=None if body is None else json.dumps(body).encode(),
        headers={"authorization": f"Bearer {key}", "content-type": "application/json"},
        method="GET" if body is None else "POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code} on {url.replace(BASE, '')}: {e.read()[:200].decode(errors='replace')}")


def gh(path, body=None):
    return call(BASE + path, GH_KEY, body)


def ask(prompt):
    """Your own model. Any provider with an OpenAI compatible endpoint works."""
    j = call(env("LLM_URL"), env("LLM_API_KEY"), {"model": env("LLM_MODEL"), "messages": [{"role": "user", "content": prompt}]})
    return j["choices"][0]["message"]["content"]


def main():
    run = gh("/v1/runs", {"set_id": env("GROUNDHOG_SET"), "mode": "frozen", "model": env("GROUNDHOG_RUN_MODEL", "claude-haiku-5-5")})
    print(f"run created, as_of {run['as_of']}")
    credits = 0
    for q in gh(f"/v1/runs/{run['id']}")["questions"]:
        s = gh("/v1/frozen/search", {"run_id": run["id"], "question_id": q["question_id"], "query": q["text"][:200], "max_results": 5})
        credits += s["credits_charged"]
        pages = ""
        if s["results"]:
            f = gh("/v1/frozen/fetch", {"run_id": run["id"], "question_id": q["question_id"], "urls": [s["results"][0]["url"]]})
            credits += f["credits_charged"]
            pages = json.dumps(f["pages"])[:6000]
        prompt = (
            f"Today is {run['as_of']}. Forecast the chance that this resolves YES.\nQuestion: {q['text']}\n"
            f"Search results: {json.dumps(s['results'])[:3000]}\nPage: {pages}\n"
            "Answer with one number between 0.01 and 0.99 and nothing else."
        )
        m = re.search(r"\d*\.?\d+", ask(prompt))
        p = min(0.99, max(0.01, float(m.group()) if m else 0.5))
        gh(f"/v1/runs/{run['id']}/forecasts", {"question_id": q["question_id"], "probability": p, "rationale": "byo-agent example"})
        print(f"{q['question_id']}: {p}")
    score = gh(f"/v1/runs/{run['id']}")["score"]
    print(f"credits spent: {credits}")
    if score:
        market = score["brier_market"]
        print(f"Brier: {score['brier_agent_all']:.4f} (market: {'n/a' if market is None else format(market, '.4f')})")
    else:
        print("Score is not ready.")


if __name__ == "__main__":
    main()
