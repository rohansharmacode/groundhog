/**
 * Minimal bring-your-own agent (docs/byo.md). Node 20 or later: npx tsx examples/byo-agent.ts
 * Needs GROUNDHOG_API_KEY, GROUNDHOG_SET, LLM_API_KEY, LLM_URL, LLM_MODEL in the environment.
 * LLM_URL is any OpenAI compatible chat completions endpoint. No key is stored in this file.
 */
const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (!v) throw new Error(`Set ${k}`);
  return v;
};
const BASE = env("GROUNDHOG_URL", "http://localhost:3000").replace(/\/$/, "");
const GH_KEY = env("GROUNDHOG_API_KEY");

async function gh<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${GH_KEY}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** Your own model. Any provider with an OpenAI compatible endpoint works. */
async function ask(prompt: string): Promise<string> {
  const res = await fetch(env("LLM_URL"), {
    method: "POST",
    headers: { authorization: `Bearer ${env("LLM_API_KEY")}`, "content-type": "application/json" },
    body: JSON.stringify({ model: env("LLM_MODEL"), messages: [{ role: "user", content: prompt }] }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const j = (await res.json()) as { choices: { message: { content: string } }[] };
  return j.choices[0].message.content;
}

type Hit = { url: string; title?: string; snippet?: string };

async function main() {
  const run = await gh<{ id: string; as_of: string }>("/v1/runs", {
    set_id: env("GROUNDHOG_SET"), mode: "frozen", model: env("GROUNDHOG_RUN_MODEL", "claude-haiku-5-5"),
  });
  console.log(`run created, as_of ${run.as_of}`);
  const { questions } = await gh<{ questions: { question_id: string; text: string }[] }>(`/v1/runs/${run.id}`);

  let credits = 0;
  for (const q of questions) {
    const s = await gh<{ results: Hit[]; credits_charged: number }>("/v1/frozen/search", {
      run_id: run.id, question_id: q.question_id, query: q.text.slice(0, 200), max_results: 5,
    });
    credits += s.credits_charged;
    let pages = "";
    if (s.results[0]) {
      const f = await gh<{ pages: unknown[]; credits_charged: number }>("/v1/frozen/fetch", {
        run_id: run.id, question_id: q.question_id, urls: [s.results[0].url],
      });
      credits += f.credits_charged;
      pages = JSON.stringify(f.pages).slice(0, 6000);
    }
    const prompt =
      `Today is ${run.as_of}. Forecast the chance that this resolves YES.\nQuestion: ${q.text}\n` +
      `Search results: ${JSON.stringify(s.results).slice(0, 3000)}\nPage: ${pages}\n` +
      `Answer with one number between 0.01 and 0.99 and nothing else.`;
    const n = Number.parseFloat((await ask(prompt)).match(/\d*\.?\d+/)?.[0] ?? "0.5");
    const probability = Math.min(0.99, Math.max(0.01, Number.isFinite(n) ? n : 0.5));
    await gh(`/v1/runs/${run.id}/forecasts`, { question_id: q.question_id, probability, rationale: "byo-agent example" });
    console.log(`${q.question_id}: ${probability}`);
  }

  const view = await gh<{ score: { brier_agent_all: number; brier_market: number | null } | null }>(`/v1/runs/${run.id}`);
  console.log(`credits spent: ${credits}`);
  console.log(view.score ? `Brier: ${view.score.brier_agent_all.toFixed(4)} (market: ${view.score.brier_market?.toFixed(4) ?? "n/a"})` : "Score is not ready.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : "error");
  process.exit(1);
});
