"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import type { QuestionView } from "../lib/api";
import { brier, f3, pct } from "../lib/format";

const STATUS: Record<QuestionView["status"], string> = {
  queued: "queued", running: "running", paused_payment: "paused 402", done: "done", error: "error",
};

/** Per question eval table. Click a row for the search trace. */
export function QuestionTable({ qs }: { qs: QuestionView[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const prev = useRef<Record<string, string>>({});
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const changed = new Set<string>();
    for (const q of qs) {
      if (prev.current[q.question_id] && prev.current[q.question_id] !== q.status) changed.add(q.question_id);
      prev.current[q.question_id] = q.status;
    }
    if (changed.size) {
      setFlash(changed);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setFlash(new Set()), 1200);
    }
  }, [qs]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (qs.length === 0) return <div className="empty">No run loaded. Configure a run on the left and press Run.</div>;

  return (
    <div style={{ overflowX: "auto" }}>
      <table className="tbl">
        <thead>
          <tr>
            <th style={{ width: 28 }}>#</th><th>Question</th><th>Status</th>
            <th className="r">Calls</th><th className="r">Docs</th><th className="r">Leaked</th>
            <th>Forecast vs market</th><th className="r">Δ</th><th className="r">Outcome</th><th className="r">Brier</th>
          </tr>
        </thead>
        <tbody>
          {qs.map((q, i) => {
            const p = q.probability, m = q.market_prob_at_as_of;
            const d = p !== null && m !== null ? p - m : null;
            const isOpen = open === q.question_id;
            return (
              <Fragment key={q.question_id}>
                <tr className={`q ${isOpen ? "open" : ""} ${flash.has(q.question_id) ? "flash" : ""}`} onClick={() => setOpen(isOpen ? null : q.question_id)}>
                  <td className="qid">{String(i + 1).padStart(2, "0")}</td>
                  <td className="qtext"><div>{q.text}</div><div className="qid">{q.question_id}</div></td>
                  <td><span className="st"><span className={`dot ${q.status}`} />{STATUS[q.status]}</span></td>
                  <td className="r num">{q.queries.length}</td>
                  <td className="r num">{q.docs_served}</td>
                  <td className="r num" style={{ color: q.docs_leaked > 0 ? "var(--bad)" : "var(--text-3)" }}>{q.docs_leaked}</td>
                  <td>
                    <div className="pbar">
                      <div className="track">
                        <div className="fill" style={{ width: `${(p ?? 0) * 100}%`, opacity: p === null ? 0 : 1 }} />
                        {m !== null && <div className="mk" style={{ left: `calc(${m * 100}% - 1px)` }} title={`market ${pct(m)}`} />}
                      </div>
                      <span className="num">{pct(p)}</span>
                      <span className="num" style={{ color: "var(--text-3)" }}>/ {pct(m)}</span>
                    </div>
                  </td>
                  <td className="r num" style={{ color: "var(--text-2)" }}>{d === null ? "–" : `${d > 0 ? "+" : ""}${(d * 100).toFixed(0)}`}</td>
                  <td className="r num">{q.outcome === null ? <span style={{ color: "var(--text-3)" }}>hidden</span> : q.outcome ? "YES" : "NO"}</td>
                  <td className="r num">{q.outcome !== null && p !== null ? f3(brier(p, q.outcome)) : "–"}</td>
                </tr>
                {isOpen && (
                  <tr><td colSpan={10} style={{ padding: 0, background: "var(--panel-2)" }}>
                    <div className="trace">
                      <div>
                        <h4>web_search queries</h4>
                        {q.queries.length ? <ol>{q.queries.map((s, k) => <li key={k}>{s}</li>)}</ol> : <span style={{ color: "var(--text-3)" }}>none yet</span>}
                      </div>
                      <div>
                        <h4>Hosts served</h4>
                        {q.hosts.length ? q.hosts.map((h) => <span key={h} className="tag host">{h}</span>) : <span style={{ color: "var(--text-3)" }}>none yet</span>}
                      </div>
                    </div>
                  </td></tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
