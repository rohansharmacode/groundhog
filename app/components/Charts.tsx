"use client";
import { useRef, useState, type MouseEvent } from "react";
import type { QuestionView } from "../lib/api";
import { brier, clock, f3, pct } from "../lib/format";

const W = 640;

/** Strip plot: one row per question on a 0 to 1 axis. A gradient beam runs from the market price to the agent forecast.
 *  The outcome diamond glows green when the agent was closer than the market, red when it was further. A faint ring shows the other web. */
export function ForecastChart({ qs, other, mode }: { qs: QuestionView[]; other?: QuestionView[]; mode: "frozen" | "live" }) {
  const [hover, setHover] = useState<number | null>(null);
  const L = 40, R = 18, T = 10, rowH = 26;
  const H = T + Math.max(1, qs.length) * rowH + 24;
  const x = (p: number) => L + p * (W - L - R);
  const h = hover !== null ? qs[hover] : null;
  const ghost = new Map((other ?? []).map((q) => [q.question_id, q.probability]));
  const agentCol = mode === "frozen" ? "var(--accent)" : "#f472b6";

  return (
    <div className="chart fc">
      <div className="legend">
        <span><i style={{ background: agentCol, boxShadow: `0 0 8px ${agentCol}` }} />{mode === "frozen" ? "Frozen" : "Live"} forecast</span>
        <span><i className="lg-mk" />Market</span>
        {other && other.length > 0 && <span><i className="lg-ghost" />{mode === "frozen" ? "Live" : "Frozen"} forecast</span>}
        <span><i className="lg-out good" />Outcome, agent closer</span>
        <span><i className="lg-out bad" />Outcome, market closer</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} onMouseLeave={() => setHover(null)} role="img" aria-label="Forecast against market per question">
        <defs>
          <linearGradient id="fc-beam-r" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stopColor="#71717a" stopOpacity="0.15" /><stop offset="1" stopColor={agentCol} stopOpacity="0.85" /></linearGradient>
          <linearGradient id="fc-beam-l" x1="1" x2="0" y1="0" y2="0"><stop offset="0" stopColor="#71717a" stopOpacity="0.15" /><stop offset="1" stopColor={agentCol} stopOpacity="0.85" /></linearGradient>
          <filter id="fc-glow" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="2.4" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
          <linearGradient id="fc-band" x1="0" x2="1"><stop offset="0" stopColor="#ef4444" stopOpacity="0.05" /><stop offset="0.5" stopColor="#ffffff" stopOpacity="0" /><stop offset="1" stopColor="#22c55e" stopOpacity="0.05" /></linearGradient>
        </defs>
        <rect x={x(0)} y={T} width={x(1) - x(0)} height={qs.length * rowH} fill="url(#fc-band)" />
        <g className="grid">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <line key={t} x1={x(t)} x2={x(t)} y1={T} y2={H - 20} strokeDasharray={t === 0.5 ? "0" : "1 4"} strokeOpacity={t === 0.5 ? 0.9 : 0.6} />
          ))}
        </g>
        <g className="axis">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => (
            <text key={t} x={x(t)} y={H - 6} textAnchor="middle">{t === 0 ? "NO" : t === 1 ? "YES" : `${t * 100}%`}</text>
          ))}
        </g>
        {qs.map((q, i) => {
          const cy = T + i * rowH + rowH / 2;
          const p = q.probability, m = q.market_prob_at_as_of, g = ghost.get(q.question_id) ?? null;
          const closer = q.outcome !== null && p !== null && m !== null ? brier(p, q.outcome) <= brier(m, q.outcome) : null;
          const outCol = closer === null ? "var(--text)" : closer ? "var(--good)" : "var(--bad)";
          const dim = hover !== null && hover !== i;
          return (
            <g key={q.question_id} className="fc-row" onMouseEnter={() => setHover(i)} opacity={dim ? 0.35 : 1} style={{ transition: "opacity 0.2s" }}>
              <rect x={0} y={cy - rowH / 2} width={W} height={rowH} fill={hover === i ? "rgba(255,255,255,0.03)" : "transparent"} />
              <text x={6} y={cy + 3.5} fill="var(--text-3)" fontFamily="var(--mono)" fontSize={10}>{String(i + 1).padStart(2, "0")}</text>
              <line x1={x(0)} x2={x(1)} y1={cy} y2={cy} stroke="var(--line)" strokeOpacity={0.7} />
              {p !== null && m !== null && Math.abs(p - m) > 0.002 && (
                <rect className="fc-beam" x={x(Math.min(p, m))} y={cy - 1.5} width={Math.abs(x(p) - x(m))} height={3} rx={1.5} fill={`url(#fc-beam-${p > m ? "r" : "l"})`} />
              )}
              {m !== null && <rect x={x(m) - 1} y={cy - 7} width={2} height={14} fill="#a1a1aa" />}
              {g !== null && <circle cx={x(g)} cy={cy} r={4} fill="none" stroke="#a1a1aa" strokeOpacity={0.6} strokeDasharray="2 2" style={{ transition: "cx 0.6s" }} />}
              {q.outcome !== null && (
                <rect x={x(q.outcome) - 4.5} y={cy - 4.5} width={9} height={9} transform={`rotate(45 ${x(q.outcome)} ${cy})`} fill="none" stroke={outCol} strokeWidth={1.6} filter="url(#fc-glow)" />
              )}
              {p !== null && <circle className="fc-dot" cx={x(p)} cy={cy} r={4.5} fill={agentCol} filter="url(#fc-glow)" style={{ transition: "cx 0.6s cubic-bezier(.2,.8,.2,1)" }} />}
              {p === null && q.status === "running" && <circle cx={x(0.5)} cy={cy} r={3} fill={agentCol}><animate attributeName="r" values="2;5;2" dur="1.2s" repeatCount="indefinite" /><animate attributeName="opacity" values="1;0.3;1" dur="1.2s" repeatCount="indefinite" /></circle>}
            </g>
          );
        })}
      </svg>
      {h && hover !== null && (
        <div className="tip rich" style={{ left: `${(x(h.probability ?? h.market_prob_at_as_of ?? 0.5) / W) * 100}%`, top: ((T + hover * rowH) / H) * 100 + "%" }}>
          <div className="tip-q">{h.text}</div>
          <div className="tip-grid">
            <span>Agent</span><b>{pct(h.probability)}</b>
            <span>Market</span><b>{pct(h.market_prob_at_as_of)}</b>
            {other && <><span>{mode === "frozen" ? "Live" : "Frozen"}</span><b>{pct(ghost.get(h.question_id) ?? null)}</b></>}
            <span>Outcome</span><b>{h.outcome === null ? "Hidden" : h.outcome ? "YES" : "NO"}</b>
            {h.outcome !== null && h.probability !== null && <><span>Brier</span><b>{f3(brier(h.probability, h.outcome))}{h.market_prob_at_as_of !== null ? ` vs ${f3(brier(h.market_prob_at_as_of, h.outcome))}` : ""}</b></>}
            {h.docs_leaked > 0 && <><span>After cutoff</span><b className="neg">{h.docs_leaked} pages</b></>}
          </div>
        </div>
      )}
    </div>
  );
}

export interface BurnPoint { t: number; v: number }
export interface BurnMark { t: number; kind: "pause" | "topup" | "start" }

/** Credit balance over time. One series, so no legend box. Pause and top-up marks are labelled. */
export function BurnChart({ pts, marks }: { pts: BurnPoint[]; marks: BurnMark[] }) {
  const ref = useRef<SVGSVGElement>(null);
  const [hi, setHi] = useState<number | null>(null);
  const H = 150, L = 40, R = 10, T = 10, B = 20;
  if (pts.length < 2) return <div className="empty">sampling…</div>;
  const t0 = pts[0]!.t, t1 = Math.max(pts[pts.length - 1]!.t, t0 + 10_000);
  const vmax = Math.max(10, ...pts.map((p) => p.v)) * 1.1;
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - v / vmax) * (H - T - B);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const area = `${d}L${x(pts[pts.length - 1]!.t)},${y(0)}L${x(t0)},${y(0)}Z`;
  const ticks = [0, vmax / 2, vmax].map((v) => Math.round(v));

  function move(e: MouseEvent<SVGSVGElement>) {
    const r = ref.current!.getBoundingClientRect();
    const tx = t0 + (((e.clientX - r.left) / r.width) * W - L) / (W - L - R) * (t1 - t0);
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p.t - tx) < Math.abs(pts[best]!.t - tx)) best = i; });
    setHi(best);
  }
  const hp = hi !== null ? pts[hi] : null;

  return (
    <div className="chart">
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} onMouseMove={move} onMouseLeave={() => setHi(null)} role="img" aria-label="Credit balance over time">
        <defs>
          <linearGradient id="burn" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="grid">{ticks.map((v) => <line key={v} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />)}</g>
        <g className="axis">
          {ticks.map((v) => <text key={v} x={L - 6} y={y(v) + 3} textAnchor="end">{v}</text>)}
          <text x={L} y={H - 4}>{clock(t0)}</text>
          <text x={W - R} y={H - 4} textAnchor="end">{clock(t1)}</text>
        </g>
        {marks.filter((m) => m.t >= t0).map((m, i) => (
          <g key={i}>
            <line x1={x(m.t)} x2={x(m.t)} y1={T} y2={H - B} stroke={m.kind === "pause" ? "var(--warn)" : "var(--text-3)"} strokeDasharray="3 3" />
            <text x={x(m.t) + 4} y={T + 9} fill={m.kind === "pause" ? "var(--warn)" : "var(--text-3)"} fontFamily="var(--mono)" fontSize={10}>
              {m.kind === "pause" ? "402" : m.kind === "topup" ? "top-up" : "run"}
            </text>
          </g>
        ))}
        <path d={area} fill="url(#burn)" />
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" />
        {hp && (
          <g>
            <line x1={x(hp.t)} x2={x(hp.t)} y1={T} y2={H - B} stroke="var(--text-3)" />
            <circle cx={x(hp.t)} cy={y(hp.v)} r={4} fill="var(--accent)" stroke="var(--panel)" strokeWidth={2} />
          </g>
        )}
      </svg>
      {hp && (
        <div className="tip" style={{ left: `${(x(hp.t) / W) * 100}%`, top: `${(y(hp.v) / H) * 100}%` }}>
          <span className="mono">{clock(hp.t)}</span> · <b className="num">{hp.v}</b> credits
        </div>
      )}
    </div>
  );
}

/** Horizontal bars for Brier scores. Lower is better. Reference line at 0.25 (always 0.5). */
export function BrierBars({ rows }: { rows: { label: string; v: number | null; n: number; accent?: boolean }[] }) {
  const L = 74, R = 56, rowH = 30, H = rows.length * rowH + 22;
  const max = 0.5;
  const x = (v: number) => L + (Math.min(v, max) / max) * (W - L - R);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Brier scores, lower is better">
        <line x1={x(0.25)} x2={x(0.25)} y1={0} y2={H - 18} stroke="var(--text-3)" strokeDasharray="3 3" />
        <text x={x(0.25)} y={H - 4} textAnchor="middle" fill="var(--text-3)" fontFamily="var(--mono)" fontSize={10}>coin flip</text>
        {rows.map((r, i) => {
          const cy = i * rowH + rowH / 2;
          return (
            <g key={r.label}>
              <text x={0} y={cy + 4} fill="var(--text-2)" fontFamily="var(--mono)" fontSize={12}>{r.label}</text>
              <line x1={L} x2={W - R} y1={cy} y2={cy} stroke="var(--line)" strokeDasharray="1 3" />
              {r.v !== null && <rect x={L} y={cy - 3} width={Math.max(2, x(r.v) - L)} height={6} rx={1} fill={r.accent ? "var(--accent)" : "var(--text-3)"} style={{ transition: "width 0.9s cubic-bezier(.22,1,.36,1)" }} className={r.accent ? "glow" : ""} />}
              {r.v !== null && <circle cx={x(r.v)} cy={cy} r={3} fill={r.accent ? "var(--accent)" : "var(--text-2)"} />}
              <text x={W - R + 10} y={cy + 4} fill={r.v === null ? "var(--text-3)" : "var(--text)"} fontFamily="var(--mono)" fontSize={13}>{r.v === null ? "···" : f3(r.v)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Tiny inline trend line for the credit meter. */
export function Sparkline({ pts, w = 72, h = 22 }: { pts: BurnPoint[]; w?: number; h?: number }) {
  const s = pts.slice(-40);
  if (s.length < 2) return <svg width={w} height={h} />;
  const max = Math.max(1, ...s.map((p) => p.v)), min = Math.min(...s.map((p) => p.v));
  const t0 = s[0]!.t, t1 = s[s.length - 1]!.t || t0 + 1;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * (w - 2) + 1;
  const y = (v: number) => h - 2 - ((v - min) / Math.max(1, max - min)) * (h - 4);
  const d = s.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const last = s[s.length - 1]!;
  return (
    <svg width={w} height={h} className="spark" aria-hidden>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={x(last.t)} cy={y(last.v)} r={2.2} fill="var(--accent)" />
    </svg>
  );
}
