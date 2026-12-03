"use client";
import { Glyph } from "./Glyph";
import type { QuestionView } from "../lib/api";
import { brier, dur, f3, pct } from "../lib/format";
import type { Span } from "./Timeline";

const STATUS: Record<QuestionView["status"], string> = {
  queued: "Queued", running: "Running", paused_payment: "Paused for payment", done: "Answered", error: "Error",
};

/** Detail for one question: forecast against market and outcome, the other run, pages, queries, hosts. */
export function Inspector({ q, idx, total, other, otherLabel, span, now, onStep }: {
  q: QuestionView | null; idx: number; total: number;
  other: QuestionView | null; otherLabel: string;
  span: Span | undefined; now: number;
  onStep: (d: 1 | -1) => void;
}) {
  if (!q) return <div className="insp empty">Select a question to see its forecast, sources and leaks. Use <span className="kbd">j</span> <span className="kbd">k</span> to move.</div>;
  const p = q.probability, m = q.market_prob_at_as_of, o = q.outcome;
  const before = Math.max(0, q.docs_served - q.docs_leaked);
  const bA = o !== null && p !== null ? brier(p, o) : null;
  const bM = o !== null && m !== null ? brier(m, o) : null;
  const mark = (v: number | null, cls: string, label: string) => v === null ? null : (
    <span className={`ax-m ${cls} ${v > 0.82 ? "end" : v < 0.18 ? "start" : ""}`} style={{ left: `${v * 100}%` }}><i />{label} {pct(v)}</span>
  );

  return (
    <div className="insp" key={q.question_id}>
      <div className="insp-nav">
        <span className="num dim">{String(idx + 1).padStart(2, "0")} of {total}</span>
        <span className={`stat st-${q.status}`}><Glyph kind={q.status} />{STATUS[q.status]}</span>
        {span && <span className="num dim">{dur((span.e ?? now) - span.s)}</span>}
        <span className="spacer" />
        <button className="btn ghost" onClick={() => onStep(-1)} title="Previous (k)">Prev</button>
        <button className="btn ghost" onClick={() => onStep(1)} title="Next (j)">Next</button>
      </div>
      <h4 className="insp-q">{q.text}</h4>

      <div className="axis-p">
        <div className="ax-track"><span className="ax-half" /></div>
        {mark(m, "mkt", "market")}
        {mark(p, "agent", "agent")}
        {other && mark(other.probability, "other", otherLabel)}
        {o !== null && <span className={`ax-o ${o ? "yes" : "no"}`} style={{ left: `${o * 100}%` }}>{o ? "YES" : "NO"}</span>}
        <div className="ax-ticks num"><span>0</span><span>50</span><span>100</span></div>
      </div>

      <dl className="insp-kv">
        <div><dt>Agent</dt><dd className="num">{pct(p)}</dd></div>
        <div><dt>Market</dt><dd className="num">{pct(m)}</dd></div>
        <div><dt>Gap</dt><dd className="num">{p !== null && m !== null ? `${p > m ? "+" : ""}${((p - m) * 100).toFixed(0)} pts` : "–"}</dd></div>
        <div><dt>Outcome</dt><dd className="num">{o === null ? "Hidden" : o ? "YES" : "NO"}</dd></div>
        <div><dt>Brier</dt><dd className={`num ${bA !== null && bM !== null ? (bA < bM ? "good" : "bad") : ""}`}>{f3(bA)}</dd></div>
        <div><dt>Market brier</dt><dd className="num dim">{f3(bM)}</dd></div>
        <div><dt>{otherLabel}</dt><dd className="num">{other ? pct(other.probability) : "Not run"}</dd></div>
        <div><dt>Searches</dt><dd className="num">{q.queries.length}</dd></div>
      </dl>

      <div className="insp-sec">
        <div className="insp-h"><span>Pages</span><span className="num dim">{q.docs_served} served</span></div>
        <div className="docbar">
          {Array.from({ length: before }, (_, i) => <i key={`b${i}`} />)}
          <span className="docbar-wall" />
          {Array.from({ length: q.docs_leaked }, (_, i) => <i key={`a${i}`} className="after" />)}
        </div>
        <p className="insp-note">
          {q.docs_served === 0 ? "No pages yet." : q.docs_leaked > 0
            ? <><b className="num">{before}</b> from before the cutoff, <b className="num bad">{q.docs_leaked}</b> from after it.</>
            : <><b className="num">{before}</b> from before the cutoff. None from after it.</>}
        </p>
      </div>

      <div className="insp-sec">
        <div className="insp-h"><span>Searches</span><span className="num dim">{q.queries.length}</span></div>
        {q.queries.length ? <ol className="insp-list">{q.queries.map((s, k) => <li key={k}><span className="num dim">{k + 1}</span>{s}</li>)}</ol> : <p className="insp-note">None yet.</p>}
      </div>

      <div className="insp-sec">
        <div className="insp-h"><span>Sources</span><span className="num dim">{q.hosts.length} hosts</span></div>
        {q.hosts.length ? <div className="hosts">{q.hosts.map((h) => <span key={h} className="host num">{h}</span>)}</div> : <p className="insp-note">None yet.</p>}
      </div>
    </div>
  );
}
