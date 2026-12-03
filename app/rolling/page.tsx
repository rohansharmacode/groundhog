"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHead, Pick, SiteNav } from "../components/SiteNav";
import { Glyph } from "../components/Glyph";
import { api, MOCK, PaymentRequiredError, RetryableError } from "../lib/api";
import { errText, MODELS, modelLabel, pub, setLabel, type Rolling } from "../lib/public";
import { useSets } from "../lib/useSets";
import { f3 } from "../lib/format";
import "../globals.css";

const KEY = "groundhog.rolling";
const W = 1100, H = 280, P = { l: 48, r: 56, t: 18, b: 36 };

/** Agent Brier against market Brier on the same questions, one point per cutoff date. Pending cutoffs show progress, never a score. */
function RollChart({ r }: { r: Rolling }) {
  const cs = r.cutoffs;
  const vals = cs.flatMap((c) => [c.brier_agent_market_subset, c.brier_market]).filter((v): v is number => v !== null);
  const y1 = Math.max(0.3, ...vals) * 1.05;
  const fx = (i: number) => (cs.length === 1 ? (P.l + W - P.r) / 2 : P.l + (i / (cs.length - 1)) * (W - P.l - P.r));
  const fy = (v: number) => H - P.b - (v / y1) * (H - P.t - P.b);
  const line = (k: "brier_agent_market_subset" | "brier_market") =>
    cs.map((c, i) => (c[k] === null ? null : `${fx(i)},${fy(c[k]!)}`)).filter(Boolean).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="an-svg roll-svg" role="img" aria-label="Brier score per cutoff date">
      {[0, 0.1, 0.2, 0.3].filter((t) => t <= y1).map((t) => (
        <g key={t}><line x1={P.l} x2={W - P.r} y1={fy(t)} y2={fy(t)} className="grid" /><text x={P.l - 8} y={fy(t) + 3} className="ax" textAnchor="end">{t.toFixed(2)}</text></g>
      ))}
      <line x1={P.l} x2={W - P.r} y1={fy(0.25)} y2={fy(0.25)} className="diag" />
      <text x={W - P.r} y={fy(0.25) - 5} className="ax" textAnchor="end">0.25, always 50%</text>
      <polyline points={line("brier_market")} fill="none" stroke="var(--text-3)" strokeDasharray="3 3" />
      <polyline points={line("brier_agent_market_subset")} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
      {cs.map((c, i) => (
        <g key={c.set_id}>
          <text x={fx(i)} y={H - P.b + 18} className="ax" textAnchor="middle">{setLabel(c.as_of ? { set_id: c.set_id, as_of: c.as_of, count: 0 } : c.set_id)}</text>
          {c.brier_market !== null && <rect x={fx(i) - 3} y={fy(c.brier_market) - 3} width={6} height={6} fill="var(--bg)" stroke="var(--text-3)" />}
          {c.status === "done" && c.brier_agent_market_subset !== null
            ? <circle cx={fx(i)} cy={fy(c.brier_agent_market_subset)} r={5} fill={c.contaminated ? "var(--bad)" : "var(--accent)"} stroke="var(--bg)" strokeWidth={1.5}><title>{`Agent ${f3(c.brier_agent_market_subset)}, market ${f3(c.brier_market)}`}</title></circle>
            : <g><line x1={fx(i)} x2={fx(i)} y1={fy(0)} y2={fy(0) - 40 * (c.n_done / Math.max(1, c.n_total))} stroke="var(--accent)" strokeWidth={3} /><text x={fx(i)} y={fy(0) - 46} className="ax" textAnchor="middle">{c.n_done}/{c.n_total}</text></g>}
        </g>
      ))}
    </svg>
  );
}

export default function RollingPage() {
  const { sets, options: _o } = useSets();
  const [model, setModel] = useState<string>(MODELS[0]);
  const [pick, setPick] = useState<string[]>([]);
  const [rid, setRid] = useState<string | null>(null);
  const [r, setR] = useState<Rolling | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const stop = useRef(false);

  useEffect(() => { if (sets.length && !pick.length) setPick(sets.filter((s) => /^\d{4}-\d{2}-\d{2}-/.test(s.set_id)).map((s) => s.set_id)); }, [sets, pick.length]);
  useEffect(() => { const s = localStorage.getItem(KEY); if (s) setRid(s); }, []);

  const refresh = useCallback(async (id: string) => {
    const v = await pub.rolling(id);
    setR(v);
    return v;
  }, []);

  useEffect(() => {
    if (!rid) return;
    refresh(rid).catch((e) => setErr(errText(e)));
    const t = setInterval(() => void refresh(rid).catch(() => {}), MOCK ? 700 : 3000);
    return () => clearInterval(t);
  }, [rid, refresh]);

  /** Answers every open question of every cutoff run, oldest cutoff first. Same execute route as the Console. */
  const work = useCallback(async (v: Rolling) => {
    if (MOCK) return; // mock cutoffs advance on their own
    setBusy(true); setErr(null); setPaused(false); stop.current = false;
    try {
      for (const c of v.cutoffs) {
        if (stop.current) break;
        if (c.status === "done") continue;
        const run = await api.getRun(c.run_id);
        for (const q of run.questions) {
          if (stop.current) break;
          if (q.status === "done") continue;
          for (let tries = 0; ; tries++) {
            try { await api.execute(c.run_id, q.question_id); break; } catch (e) {
              if (e instanceof RetryableError && tries < 3) { await new Promise((res) => setTimeout(res, e.retryAfter * 1000)); continue; }
              throw e;
            }
          }
          void refresh(v.rolling_id).catch(() => {});
        }
      }
    } catch (e) {
      if (e instanceof PaymentRequiredError) setPaused(true);
      else setErr(errText(e));
    } finally {
      setBusy(false);
      void refresh(v.rolling_id).catch(() => {});
    }
  }, [refresh]);

  const start = async () => {
    setErr(null);
    try {
      const res = await pub.startRolling(pick, model);
      localStorage.setItem(KEY, res.rolling_id);
      setRid(res.rolling_id);
      const v = await refresh(res.rolling_id);
      void work(v);
    } catch (e) { setErr(errText(e)); }
  };

  const ordered = [...pick].sort();
  return (
    <div className="app sub">
      <SiteNav here="/rolling" />
      <PageHead title="Rolling backtest" sub="One model, several cutoff dates. A score that holds across dates is not luck on one month." />
      <main className="page">
        {err && <div className="err" onClick={() => setErr(null)}>{err}</div>}
        <section className="card">
          <div className="card-h"><span className="card-t">New rolling run</span><span className="card-d">One frozen run per cutoff. Each run is billed like a normal run.</span></div>
          <div className="card-c roll-form">
            <Pick label="Model" value={model} options={MODELS.map((m) => [m, modelLabel(m)] as [string, string])} onChange={setModel} disabled={busy} />
            <fieldset className="checks" disabled={busy}>
              <legend>Cutoffs</legend>
              {sets.filter((s) => /^\d{4}-\d{2}-\d{2}-/.test(s.set_id)).map((s) => (
                <label key={s.set_id}>
                  <input type="checkbox" checked={pick.includes(s.set_id)} onChange={(e) => setPick((p) => (e.target.checked ? [...p, s.set_id] : p.filter((x) => x !== s.set_id)))} />
                  <span>{setLabel(s)}</span><span className="dim num">{s.count} q</span>
                </label>
              ))}
            </fieldset>
            <span className="spacer" />
            <button className="go" onClick={() => void start()} disabled={busy || ordered.length === 0}>Start {ordered.length} cutoff{ordered.length === 1 ? "" : "s"}</button>
          </div>
        </section>

        {paused && (
          <div className="next bad">
            <div className="next-t"><b>Out of credits</b><span>Top up in the Console, then come back and resume. Answered questions are not run again.</span></div>
            <a className="btn" href="/">Open the Console</a>
            {r && <button className="go" onClick={() => void work(r)}>Resume</button>}
          </div>
        )}

        {r && (
          <section className="card">
            <div className="card-h">
              <span className="card-t">{modelLabel(r.model)}</span>
              <span className="card-d">{r.n_cutoffs_done} of {r.n_cutoffs} cutoffs done{r.mean_excludes ? `, ${r.mean_excludes} left out of the mean (contaminated)` : ""}</span>
              <span className="spacer" />
              {busy && <span className="stat st-running"><Glyph kind="running" />Running</span>}
              {!busy && !r.complete && !MOCK && !paused && <button className="btn sm" onClick={() => void work(r)}>Resume</button>}
            </div>
            <div className="card-c">
              <RollChart r={r} />
              <div className="an-legend"><span><i style={{ background: "var(--accent)" }} />Agent, on questions with a market price</span><span><i className="mk" />Market</span></div>
              <table className="tbl roll-tbl">
                <thead><tr><th>Cutoff</th><th>Progress</th><th className="r">Brier, all</th><th className="r">Agent, market qs</th><th className="r">Market</th><th className="r">Market qs</th><th>Flags</th></tr></thead>
                <tbody>
                  {r.cutoffs.map((c) => (
                    <tr key={c.set_id}>
                      <td>{setLabel(c.as_of ? { set_id: c.set_id, as_of: c.as_of, count: 0 } : c.set_id)}</td>
                      <td><span className="pbar"><span className="track"><span className="fill" style={{ width: `${(c.n_done / Math.max(1, c.n_total)) * 100}%` }} /></span></span> <span className="num dim">{c.n_done}/{c.n_total}</span></td>
                      <td className="r num">{f3(c.brier)}</td>
                      <td className={`r num ${c.contaminated ? "neg" : c.brier_agent_market_subset !== null && c.brier_market !== null ? (c.brier_agent_market_subset < c.brier_market ? "pos" : "neg") : ""}`}>{f3(c.brier_agent_market_subset)}</td>
                      <td className="r num">{f3(c.brier_market)}</td>
                      <td className="r num">{c.n_market ?? "–"}</td>
                      <td>{c.contaminated ? <span className="tag bad" title="Model trained after this cutoff: it may already know the answers. Left out of the mean.">Contaminated</span> : <span className="dim">–</span>}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr><td>Mean of done cutoffs</td><td className="dim">{r.complete ? "final" : "not final yet"}</td><td className="r num">{f3(r.mean?.brier)}</td><td className="r num">{f3(r.mean?.brier_agent_market_subset)}</td><td className="r num">{f3(r.mean?.brier_market)}</td><td /><td /></tr>
                </tfoot>
              </table>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
