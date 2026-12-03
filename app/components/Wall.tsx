"use client";
import { useState } from "react";
import type { RunMode } from "../../lib/types";
import type { QuestionView } from "../lib/api";

/**
 * The cutoff wall. Every served page is one tick. Pages from before the cutoff stack against
 * the left of the wall; pages from after it land on the right. In a frozen run those are
 * blocked before the model sees them (outlined). In a control run they reach the model (solid red).
 * This is a count per question, not a time axis.
 */
export function Wall({ qs, mode, asOf }: { qs: QuestionView[]; mode: RunMode; asOf: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const date = (() => {
    const d = new Date(asOf);
    return Number.isNaN(d.getTime()) ? asOf : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  })();
  const before = qs.reduce((s, q) => s + Math.max(0, q.docs_served - q.docs_leaked), 0);
  const after = qs.reduce((s, q) => s + q.docs_leaked, 0);
  const pg = (n: number) => (n === 1 ? "page" : "pages");
  const h = hover ? qs.find((q) => q.question_id === hover) : null;

  return (
    <div className={`wall ${mode}`}>
      <div className="wall-head">
        <span className="wall-kicker">{mode === "frozen" ? "The web, frozen at" : "Live web, measured against the cutoff of"}</span>
        <span className="wall-date">{date}</span>
      </div>
      <div className="wall-field" onMouseLeave={() => setHover(null)}>
        <div className="wall-side before">
          {qs.map((q) => {
            const n = Math.max(0, q.docs_served - q.docs_leaked);
            return n > 0 ? (
              <span key={q.question_id} className={`wall-grp ${hover === q.question_id ? "on" : ""}`} onMouseEnter={() => setHover(q.question_id)}>
                {Array.from({ length: n }, (_, i) => <i key={i} />)}
              </span>
            ) : null;
          })}
        </div>
        <div className="wall-line" aria-hidden><span /></div>
        <div className="wall-side after">
          {qs.map((q) =>
            q.docs_leaked > 0 ? (
              <span key={q.question_id} className={`wall-grp ${hover === q.question_id ? "on" : ""}`} onMouseEnter={() => setHover(q.question_id)}>
                {Array.from({ length: q.docs_leaked }, (_, i) => <i key={i} />)}
              </span>
            ) : null,
          )}
        </div>
      </div>
      <p className="wall-read">
        {h ? (
          <>{h.text} <b>{h.docs_served - h.docs_leaked}</b> {pg(h.docs_served - h.docs_leaked)} from before the cutoff, <b className="after">{h.docs_leaked}</b> from after.</>
        ) : before + after === 0 ? (
          <>Every page the agent reads lands here. Pages from after the cutoff fall on the right of the line.</>
        ) : mode === "frozen" ? (
          <><b>{before}</b> {pg(before)} served from before the cutoff. {after > 0 ? <><b className="after">{after}</b> from after it blocked.</> : <>Nothing from after it got through.</>}</>
        ) : (
          <><b>{before}</b> {pg(before)} from before the cutoff. <b className="after">{after}</b> from after it reached the agent.</>
        )}
      </p>
    </div>
  );
}
