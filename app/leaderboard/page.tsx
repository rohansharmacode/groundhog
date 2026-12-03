"use client";
import { useEffect, useState } from "react";
import { PageHead, Pick, SiteNav } from "../components/SiteNav";
import { errText, modelLabel, pub, type Leaderboard } from "../lib/public";
import { useSets } from "../lib/useSets";
import { f3 } from "../lib/format";
import "../globals.css";

/** Brier axis for the bars: 0 to 0.30. 0.25 is always answering 50%. */
const MAX = 0.3;
const x = (b: number) => `${Math.min(100, (b / MAX) * 100)}%`;

export default function LeaderboardPage() {
  const { set, choose, options, err: setErr } = useSets();
  const [lb, setLb] = useState<Leaderboard | null>(null);
  const [err, setErr2] = useState<string | null>(null);

  useEffect(() => {
    if (!set) return;
    setLb(null); setErr2(null);
    pub.leaderboard(set).then(setLb).catch((e) => setErr2(errText(e)));
  }, [set]);

  return (
    <div className="app sub">
      <SiteNav here="/leaderboard" />
      <PageHead title="Leaderboard" sub="Models ranked by Brier score on the frozen web. Lower is better.">
        <Pick label="Set" value={set} options={options} onChange={choose} />
      </PageHead>
      <main className="page">
        {(err || setErr) && <div className="err">{err ?? setErr}</div>}
        <section className="card">
          <div className="card-h"><span className="card-t">Best run per model</span><span className="card-d">Only finished frozen runs count. Stub and contaminated runs are left out.</span></div>
          <div className="card-c">
            {!lb && !err && <div className="empty">Loading…</div>}
            {lb && lb.models.length === 0 && (
              <div className="empty">No finished frozen run on this set yet. Pick a model in the <a href={`/?set=${set}`}>Console</a> and run the frozen web.</div>
            )}
            {lb && lb.models.length > 0 && (
              <div className="lb" role="table">
                <div className="lb-r lb-h" role="row">
                  <span>#</span><span>Model</span><span>Brier, best run</span><span className="r">Brier</span>
                  <span className="r" title="Agent Brier minus market Brier, on the questions that have a market price">vs market</span>
                  <span className="r" title="Questions where the agent was closer than the market">Beat market</span>
                  <span className="r">Latest</span><span className="r">Runs</span><span className="r">Report</span>
                </div>
                <div className="lb-axis" aria-hidden>
                  <span /><span />
                  <span className="lb-scale">{[0, 0.1, 0.2, 0.3].map((t) => <i key={t} style={{ left: x(t) }}>{t.toFixed(2)}</i>)}</span>
                </div>
                {lb.models.map((m, i) => {
                  const d = m.best.brier_agent_market_subset !== null && m.best.brier_market !== null ? m.best.brier_agent_market_subset - m.best.brier_market : null;
                  return (
                    <div key={m.model} className={`lb-r ${i === 0 ? "top" : ""}`} role="row">
                      <span className="qid">{String(i + 1).padStart(2, "0")}</span>
                      <span className="lb-m"><b>{modelLabel(m.model)}</b><code>{m.model}</code></span>
                      <span className="lb-bar" title={`Best ${f3(m.best.brier)}, latest ${f3(m.latest.brier)}`}>
                        <i className="lb-coin" style={{ left: x(0.25) }} title="0.25: always answer 50%" />
                        <i className="lb-fill" style={{ width: x(m.best.brier) }} />
                        <i className="lb-latest" style={{ left: x(m.latest.brier) }} />
                      </span>
                      <span className="r num lb-b">{f3(m.best.brier)}</span>
                      <span className={`r num ${d === null ? "dim" : d < 0 ? "pos" : d > 0 ? "neg" : ""}`}>{d === null ? "–" : `${d > 0 ? "+" : ""}${d.toFixed(3)}`}</span>
                      <span className="r num">{m.best.beat_market_count}<span className="dim">/{m.best.n_market}</span></span>
                      <span className="r num dim">{f3(m.latest.brier)}</span>
                      <span className="r num">{m.runs}</span>
                      <span className="r">{m.best.share_id ? <a href={`/r/${m.best.share_id}`}>Open</a> : <span className="dim" title="The owner did not share this run">Private</span>}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {lb && lb.models.length > 0 && (
            <div className="card-f">
              <span><i className="lg-fill" />best run</span><span><i className="lg-latest" />latest run</span><span><i className="lg-coin" />0.25, always 50%</span>
              <span className="spacer" />
              <span className="dim">Compare &quot;vs market&quot; only on questions with a market price ({lb.models[0]!.best.n_market} of {lb.models[0]!.best.n})</span>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
