"use client";
import { use, useEffect, useState } from "react";
import { SiteNav } from "../../components/SiteNav";
import { ForecastChart } from "../../components/Charts";
import { QuestionTable } from "../../components/QuestionTable";
import type { QuestionView } from "../../lib/api";
import { f3, STUB_MODEL_ID } from "../../lib/format";
import { errText, modelLabel, pub, setLabel, type PublicReport } from "../../lib/public";
import "../../globals.css";

/** Read-only report for a run its owner shared. Reads GET /v1/public/reports/{share_id}. No run id, no queries. */
export default function ReportPage({ params }: { params: Promise<{ share_id: string }> }) {
  const { share_id } = use(params);
  const [r, setR] = useState<PublicReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  useEffect(() => { pub.report(share_id).then(setR).catch((e) => setErr(errText(e))); }, [share_id]);

  const qs: QuestionView[] = (r?.questions ?? []).map((q) => ({ ...q, queries: [] }));
  const s = r?.score ?? null;
  const done = qs.filter((q) => q.status === "done").length;
  const finished = !!r && done === qs.length && qs.length > 0;
  const stub = r?.run.model === STUB_MODEL_ID;
  const leaked = s?.docs_leaked ?? qs.reduce((a, q) => a + q.docs_leaked, 0);
  const served = s?.docs_served ?? qs.reduce((a, q) => a + q.docs_served, 0);
  const flags: [string, "bad" | "warn", string?][] = [];
  if (stub) flags.push(["Stub model, not a real result", "bad"]);
  if (r?.run.contaminated) flags.push(["Contaminated: the model may have seen the answers", "bad", "Model trained after this cutoff: it may already know the answers."]);
  if (leaked > 0) flags.push([`Read ${leaked} pages from after the cutoff`, "bad"]);
  if (r && !finished) flags.push([`Not finished: ${done} of ${qs.length} questions. Scores show when every question is done.`, "warn"]);
  if (r?.degraded) flags.push(["Degraded: date filter only", "warn"]);
  if (r?.replay) flags.push(["REPLAY: a recorded run, served from the replay store", "warn"]);
  const trusted = finished && !stub && !r?.run.contaminated && leaked === 0;

  return (
    <div className="app sub">
      <SiteNav here="" />
      <main className="page">
        {err && <section className="card"><div className="card-c"><p className="lead">{err}</p><a className="btn" href="/">Open Groundhog</a></div></section>}
        {!r && !err && <section className="card"><div className="card-c empty">Loading…</div></section>}
        {r && (
          <>
            <header className="rep-h card">
              <div>
                <div className="wall-kicker">Shared report · {r.run.mode === "frozen" ? "Frozen web" : "Live web"}</div>
                <div className="rep-date">{new Date(r.run.as_of).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}</div>
                <div className="dim">Cutoff. The agent saw the web as it was on this date{r.run.mode === "live" ? ", but this run used today's web as a control" : ""}.</div>
              </div>
              <dl className="rep-kv">
                <div><dt>Model</dt><dd>{modelLabel(r.run.model)}</dd></div>
                <div><dt>Set</dt><dd>{setLabel(r.run.set_id)}</dd></div>
                <div><dt>Questions</dt><dd className="num">{qs.length}</dd></div>
                <div><dt>Status</dt><dd>{finished ? "Finished" : "In progress"}</dd></div>
              </dl>
            </header>
            {flags.length > 0 && <div className="flags">{flags.map(([t, k, tip]) => <span key={t} className={`tag ${k}`} title={tip}>{t}</span>)}</div>}
            <section className="card run-card">
              <div className="metrics">
                <div className={`metric ${trusted ? "good" : s ? "bad" : ""}`}><div className="m-k">Brier, all questions</div><div className="m-v num">{f3(s?.brier_agent_all)}</div><div className="m-s">{s ? (trusted ? "Lower is better. 0.250 is always 50%." : "Not trusted. See the flags above.") : "Shows when every question is done."}</div></div>
                <div className="metric"><div className="m-k" title="Agent Brier score on only the questions that have a market price">Agent, priced only</div><div className="m-v num">{f3(s?.brier_agent_market_subset)}</div><div className="m-s">{s ? `${s.n_market} questions with a market price` : "–"}</div></div>
                <div className="metric"><div className="m-k">Market</div><div className="m-v num">{f3(s?.brier_market)}</div><div className="m-s">{s ? `Agent closer on ${s.beat_market_count} of ${s.n_market}` : "–"}</div></div>
                <div className={`metric ${leaked ? "bad" : ""}`}><div className="m-k">Pages after the cutoff</div><div className="m-v num">{leaked}<span className="dim">/{served}</span></div><div className="m-s">{leaked ? "These pages could show the answer." : "None."}</div></div>
              </div>
            </section>
            <div className="cols rep-cols">
              <section className="card">
                <div className="card-h"><span className="card-t">Questions</span></div>
                <div className="card-c"><QuestionTable qs={qs} focus={focus} onFocus={setFocus} noSearches /></div>
              </section>
              <section className="card">
                <div className="card-h"><span className="card-t">Forecasts</span><span className="card-d">Agent against the market price at the cutoff, and the outcome.</span></div>
                <div className="card-c"><ForecastChart qs={qs} mode={r.run.mode} /></div>
              </section>
            </div>
            <p className="rep-foot dim">Made with <a href="/">Groundhog</a>, backtesting for AI agents on a frozen web. <a href="/docs">Run your own agent</a>.</p>
          </>
        )}
      </main>
    </div>
  );
}
