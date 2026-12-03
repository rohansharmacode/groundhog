"use client";
import { useState } from "react";
import type { QuestionView } from "../lib/api";
import { dur } from "../lib/format";
import type { BurnMark } from "./Charts";

export interface Span { s: number; e: number | null }

/** Run timeline: one lane per question, a bar from first "running" to "done". Like a trace view. */
export function Timeline({ qs, spans, start, now, marks }: { qs: QuestionView[]; spans: Record<string, Span>; start: number | null; now: number; marks: BurnMark[] }) {
  const [hover, setHover] = useState<string | null>(null);
  if (!start || qs.length === 0) return <div className="empty">The trace fills in as the agent works through each question.</div>;
  const ends = Object.values(spans).map((s) => s.e ?? now);
  const end = Math.max(start + 5_000, now, ...ends);
  const pos = (t: number) => ((t - start) / (end - start)) * 100;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => start + k * (end - start));

  return (
    <div className="tl">
      <div className="tl-axis">
        {ticks.map((t, i) => <span key={i} style={{ left: `${pos(t)}%` }}>{dur(t - start)}</span>)}
      </div>
      <div className="tl-body">
        {ticks.map((t, i) => <div key={i} className="tl-grid" style={{ left: `calc(52px + (100% - 52px) * ${pos(t) / 100})` }} />)}
        {marks.filter((m) => m.kind !== "start" && m.t >= start).map((m, i) => (
          <div key={i} className={`tl-mark ${m.kind}`} style={{ left: `calc(52px + (100% - 52px) * ${Math.min(100, pos(m.t)) / 100})` }} title={m.kind === "pause" ? "402 payment required" : "credits granted"} />
        ))}
        {qs.map((q) => {
          const sp = spans[q.question_id];
          const e = sp ? (sp.e ?? now) : null;
          return (
            <div key={q.question_id} className={`tl-row ${hover === q.question_id ? "on" : ""}`} onMouseEnter={() => setHover(q.question_id)} onMouseLeave={() => setHover(null)}>
              <span className="tl-id">{q.question_id}</span>
              <div className="tl-lane">
                {sp && e !== null && (
                  <div className={`tl-bar ${q.status}`} style={{ left: `${pos(sp.s)}%`, width: `${Math.max(0.6, pos(e) - pos(sp.s))}%` }}>
                    {q.queries.map((_, k) => <i key={k} style={{ left: `${((k + 1) / (q.queries.length + 1)) * 100}%` }} />)}
                  </div>
                )}
                {hover === q.question_id && sp && e !== null && (
                  <div className="tl-tip" style={{ left: `${Math.min(80, pos(sp.s))}%` }}>
                    <b>{q.question_id}</b> · {q.status.replace("_", " ")} · {dur(e - sp.s)} · {q.queries.length} searches · {q.docs_served} docs
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
