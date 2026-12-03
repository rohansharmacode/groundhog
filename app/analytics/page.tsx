"use client";
import { useEffect, useState } from "react";
import { PageHead, Pick, SiteNav } from "../components/SiteNav";
import { errText, modelLabel, pub, type Analytics, type Bin, type FrontierRow } from "../lib/public";
import { useSets } from "../lib/useSets";
import { f3, pct } from "../lib/format";
import "../globals.css";

/** One colour per model, fixed so a model looks the same on both charts. The market is a dashed grey line. */
const COLOR: Record<string, string> = { "claude-opus-5-5": "var(--accent)", "claude-sonnet-5-5": "var(--text)", "claude-haiku-5-5": "#8b93a1" };
const col = (m: string) => COLOR[m] ?? "var(--text-2)";

const W = 460, H = 360, P = { l: 44, r: 16, t: 16, b: 40 };
const sx = (v: number) => P.l + v * (W - P.l - P.r);
const sy = (v: number) => H - P.b - v * (H - P.t - P.b);

type Tip = { x: number; y: number; who: string; b: Bin } | null;

function Calibration({ data, focus, setFocus }: { data: Analytics; focus: string | null; setFocus: (m: string | null) => void }) {
  const [tip, setTip] = useState<Tip>(null);
  // Market first, so model dots draw on top and stay hoverable.
  const series = [{ key: "market", bins: data.calibration.market }, ...data.calibration.models.map((m) => ({ key: m.model, bins: m.bins }))];
  const max = Math.max(1, ...series.flatMap((s) => s.bins.map((b) => b.count)));
  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="an-svg" role="img" aria-label="Calibration curve: forecast against observed frequency">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={sx(t)} x2={sx(t)} y1={sy(0)} y2={sy(1)} className="grid" />
            <line x1={sx(0)} x2={sx(1)} y1={sy(t)} y2={sy(t)} className="grid" />
            <text x={sx(t)} y={H - P.b + 16} className="ax" textAnchor="middle">{pct(t)}</text>
            <text x={P.l - 8} y={sy(t) + 3} className="ax" textAnchor="end">{pct(t)}</text>
          </g>
        ))}
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} className="diag" />
        <text x={(sx(0) + sx(1)) / 2} y={H - 4} className="ax lbl" textAnchor="middle">FORECAST</text>
        <text x={12} y={(sy(0) + sy(1)) / 2} className="ax lbl" textAnchor="middle" transform={`rotate(-90 12 ${(sy(0) + sy(1)) / 2})`}>HAPPENED</text>
        {series.map((s) => {
          const pts = s.bins.filter((b) => b.mean_forecast !== null && b.observed_frequency !== null && b.count > 0);
          const dim = focus !== null && focus !== s.key;
          const c = s.key === "market" ? "var(--text-3)" : col(s.key);
          return (
            <g key={s.key} className={`series ${dim ? "dim" : ""}`}>
              <polyline fill="none" stroke={c} strokeWidth={s.key === "market" ? 1 : 1.5} strokeDasharray={s.key === "market" ? "3 3" : undefined}
                points={pts.map((b) => `${sx(b.mean_forecast!)},${sy(b.observed_frequency!)}`).join(" ")} />
              {pts.map((b) => {
                const r = 2.5 + 4 * Math.sqrt(b.count / max);
                return s.key === "market"
                  ? <rect key={b.bin} x={sx(b.mean_forecast!) - r / 2} y={sy(b.observed_frequency!) - r / 2} width={r} height={r} fill="var(--bg)" stroke={c}
                      onMouseEnter={() => setTip({ x: sx(b.mean_forecast!), y: sy(b.observed_frequency!), who: "Market", b })} onMouseLeave={() => setTip(null)} />
                  : <circle key={b.bin} cx={sx(b.mean_forecast!)} cy={sy(b.observed_frequency!)} r={r} fill={c} stroke="var(--bg)" strokeWidth={1.5}
                      onMouseEnter={() => setTip({ x: sx(b.mean_forecast!), y: sy(b.observed_frequency!), who: modelLabel(s.key), b })} onMouseLeave={() => setTip(null)} />;
              })}
            </g>
          );
        })}
      </svg>
      {tip && (
        <div className="tip rich" style={{ left: `${(tip.x / W) * 100}%`, top: `${(tip.y / H) * 100}%` }}>
          <b>{tip.who}</b>
          <div className="tip-grid">
            <span>Bin</span><span className="num">{pct(tip.b.lo)} to {pct(tip.b.hi)}</span>
            <span>Forecasts</span><span className="num">{tip.b.count}</span>
            <span>Mean forecast</span><span className="num">{pct(tip.b.mean_forecast)}</span>
            <span>Happened</span><span className="num">{pct(tip.b.observed_frequency)}</span>
          </div>
        </div>
      )}
      <div className="an-legend">
        {data.calibration.models.map((m) => (
          <button key={m.model} className={focus === m.model ? "on" : ""} onMouseEnter={() => setFocus(m.model)} onMouseLeave={() => setFocus(null)} onClick={() => setFocus(focus === m.model ? null : m.model)}>
            <i style={{ background: col(m.model) }} />{modelLabel(m.model)}
          </button>
        ))}
        <span><i className="mk" />Market price</span>
        <span className="dim">Dot size is the number of forecasts in the bin.</span>
      </div>
    </div>
  );
}

function Frontier({ rows, focus, setFocus }: { rows: FrontierRow[]; focus: string | null; setFocus: (m: string | null) => void }) {
  const P = { l: 58, r: 16, t: 16, b: 40 };
  const xs = rows.map((r) => r.mean_credits_per_run), ys = rows.map((r) => r.mean_brier);
  const x0 = 0, x1 = Math.max(10, ...xs) * 1.15;
  const y0 = Math.max(0, Math.min(...ys) - 0.04), y1 = Math.max(...ys) + 0.04;
  const fx = (v: number) => P.l + ((v - x0) / (x1 - x0)) * (W - P.l - P.r);
  // Lower Brier is better, so better is up.
  const fy = (v: number) => P.t + ((v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const pareto = rows.filter((r) => r.pareto).sort((a, b) => a.mean_credits_per_run - b.mean_credits_per_run);
  const step = pareto.map((r, i) => (i === 0 ? `M${fx(r.mean_credits_per_run)},${fy(r.mean_brier)}` : `H${fx(r.mean_credits_per_run)}V${fy(r.mean_brier)}`)).join("");
  const ticksX = [0, 0.25, 0.5, 0.75, 1].map((t) => x0 + t * (x1 - x0));
  const ticksY = [0, 0.25, 0.5, 0.75, 1].map((t) => y0 + t * (y1 - y0));
  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="an-svg" role="img" aria-label="Cost against Brier score per model">
        {ticksX.map((t) => <g key={`x${t}`}><line x1={fx(t)} x2={fx(t)} y1={P.t} y2={H - P.b} className="grid" /><text x={fx(t)} y={H - P.b + 16} className="ax" textAnchor="middle">{Math.round(t)}</text></g>)}
        {ticksY.map((t) => <g key={`y${t}`}><line x1={P.l} x2={W - P.r} y1={fy(t)} y2={fy(t)} className="grid" /><text x={P.l - 8} y={fy(t) + 3} className="ax" textAnchor="end">{t.toFixed(3)}</text></g>)}
        <text x={(P.l + W - P.r) / 2} y={H - 4} className="ax lbl" textAnchor="middle">CREDITS PER RUN</text>
        <text x={12} y={(P.t + H - P.b) / 2} className="ax lbl" textAnchor="middle" transform={`rotate(-90 12 ${(P.t + H - P.b) / 2})`}>BRIER, LOWER IS BETTER</text>
        <text x={P.l + 8} y={P.t + 14} className="ax">↖ cheaper and more accurate</text>
        {pareto.length > 1 && <path d={step} fill="none" stroke="var(--line-2)" strokeWidth={1} strokeDasharray="4 3" />}
        {rows.map((r) => {
          const cx = fx(r.mean_credits_per_run), cy = fy(r.mean_brier), dim = focus !== null && focus !== r.model, left = cx > W * 0.7;
          return (
            <g key={r.model} className={`series ${dim ? "dim" : ""}`} onMouseEnter={() => setFocus(r.model)} onMouseLeave={() => setFocus(null)}>
              <circle cx={cx} cy={cy} r={6} fill={r.pareto ? col(r.model) : "var(--bg)"} stroke={col(r.model)} strokeWidth={1.5} />
              <text x={left ? cx - 10 : cx + 10} y={cy - 8} className="pt-l" textAnchor={left ? "end" : "start"}>{modelLabel(r.model)}</text>
              <text x={left ? cx - 10 : cx + 10} y={cy + 6} className="ax" textAnchor={left ? "end" : "start"}>{f3(r.mean_brier)} · {Math.round(r.mean_credits_per_run)} cr</text>
            </g>
          );
        })}
      </svg>
      <div className="an-legend">
        <span><i className="solid" />On the frontier: no model is both cheaper and better</span>
        <span><i className="hollow" />Off the frontier</span>
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  const { set, choose, options, err: setErr } = useSets();
  const [data, setData] = useState<Analytics | null>(null);
  const [err, setErr2] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);

  useEffect(() => {
    if (!set) return;
    setData(null); setErr2(null);
    pub.analytics(set).then(setData).catch((e) => setErr2(errText(e)));
  }, [set]);

  const empty = data && data.frontier.length === 0 && data.calibration.models.length === 0;
  return (
    <div className="app sub">
      <SiteNav here="/analytics" />
      <PageHead title="Calibration and cost" sub="When a model says 70%, does it happen 7 times in 10? And what does each point of accuracy cost?">
        <Pick label="Set" value={set} options={options} onChange={choose} />
      </PageHead>
      <main className="page">
        {(err || setErr) && <div className="err">{err ?? setErr}</div>}
        {!data && !err && <section className="card"><div className="card-c empty">Loading…</div></section>}
        {empty && <section className="card"><div className="card-c empty">No finished frozen run on this set yet. Pick a model in the <a href={`/?set=${set}`}>Console</a> and run the frozen web.</div></section>}
        {data && !empty && (
          <>
            <div className="cols an-cols">
              <section className="card">
                <div className="card-h"><span className="card-t">Calibration</span><span className="card-d">Forecasts pooled in 10 bins. On the diagonal is perfect.</span></div>
                <div className="card-c"><Calibration data={data} focus={focus} setFocus={setFocus} /></div>
              </section>
              <section className="card">
                <div className="card-h"><span className="card-t">Cost against accuracy</span><span className="card-d">Mean credits per run and mean Brier per model.</span></div>
                <div className="card-c"><Frontier rows={data.frontier} focus={focus} setFocus={setFocus} /></div>
              </section>
            </div>
            <section className="card">
              <div className="card-h"><span className="card-t">Per model</span></div>
              <div className="card-c">
                <table className="tbl">
                  <thead><tr><th>Model</th><th className="r">Runs</th><th className="r">Questions</th><th className="r">Mean Brier</th><th className="r">Credits per run</th><th className="r">Credits per question</th><th>Frontier</th></tr></thead>
                  <tbody>
                    {data.frontier.map((r) => (
                      <tr key={r.model} onMouseEnter={() => setFocus(r.model)} onMouseLeave={() => setFocus(null)} className={focus === r.model ? "hl" : ""}>
                        <td><i className="sw" style={{ background: col(r.model) }} />{modelLabel(r.model)}</td>
                        <td className="r num">{r.runs}</td><td className="r num">{r.questions}</td><td className="r num">{f3(r.mean_brier)}</td>
                        <td className="r num">{r.mean_credits_per_run.toFixed(1)}</td><td className="r num">{r.mean_credits_per_question.toFixed(1)}</td>
                        <td>{r.pareto ? "Yes" : <span className="dim">No</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
