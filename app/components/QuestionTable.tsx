"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { QuestionView } from "../lib/api";
import { brier, f3, pct } from "../lib/format";

const STATUS: Record<QuestionView["status"], string> = {
  queued: "queued", running: "running", paused_payment: "paused 402", done: "done", error: "error",
};

type SortKey = "idx" | "status" | "calls" | "docs" | "leaked" | "p" | "delta" | "brier";
type Filter = "all" | "active" | "done" | "leaked" | "disagree";
const ORDER: Record<QuestionView["status"], number> = { running: 0, paused_payment: 1, error: 2, queued: 3, done: 4 };

/** Per question eval table. Sort by header, filter by chip, click a row for the search trace. */
export function QuestionTable({ qs, focus, onFocus }: { qs: QuestionView[]; focus?: string | null; onFocus?: (id: string | null) => void }) {
  const [openLocal, setOpenLocal] = useState<string | null>(null);
  const open = focus !== undefined ? focus : openLocal;
  const setOpen = onFocus ?? setOpenLocal;
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "idx", dir: 1 });
  const [filter, setFilter] = useState<Filter>("all");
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

  const rows = useMemo(() => {
    const idx = new Map(qs.map((q, i) => [q.question_id, i]));
    const val = (q: QuestionView): number => {
      const p = q.probability, m = q.market_prob_at_as_of;
      switch (sort.k) {
        case "status": return ORDER[q.status];
        case "calls": return q.queries.length;
        case "docs": return q.docs_served;
        case "leaked": return q.docs_leaked;
        case "p": return p ?? -1;
        case "delta": return p !== null && m !== null ? Math.abs(p - m) : -1;
        case "brier": return q.outcome !== null && p !== null ? brier(p, q.outcome) : -1;
        default: return idx.get(q.question_id)!;
      }
    };
    const keep = (q: QuestionView) =>
      filter === "all" ? true
      : filter === "active" ? q.status !== "done" && q.status !== "queued"
      : filter === "done" ? q.status === "done"
      : filter === "leaked" ? q.docs_leaked > 0
      : q.probability !== null && q.market_prob_at_as_of !== null && Math.abs(q.probability - q.market_prob_at_as_of) >= 0.15;
    return qs.filter(keep).sort((a, b) => (val(a) - val(b)) * sort.dir || idx.get(a.question_id)! - idx.get(b.question_id)!);
  }, [qs, sort, filter]);

  if (qs.length === 0) return <div className="empty">press <span className="kbd">run</span> or <span className="kbd">⌘K</span></div>;

  const counts: Record<Filter, number> = {
    all: qs.length,
    active: qs.filter((q) => q.status !== "done" && q.status !== "queued").length,
    done: qs.filter((q) => q.status === "done").length,
    leaked: qs.filter((q) => q.docs_leaked > 0).length,
    disagree: qs.filter((q) => q.probability !== null && q.market_prob_at_as_of !== null && Math.abs(q.probability - q.market_prob_at_as_of) >= 0.15).length,
  };
  const th = (k: SortKey, label: string, cls = "") => (
    <th className={`sortable ${cls} ${sort.k === k ? "on" : ""}`} onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : k === "idx" ? 1 : -1 }))}>
      {label}<span className="arrow">{sort.k === k ? (sort.dir === 1 ? "↑" : "↓") : ""}</span>
    </th>
  );

  return (
    <div>
      <div className="chips">
        {(["all", "active", "done", "leaked", "disagree"] as Filter[]).map((f) => (
          <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
            {f === "disagree" ? "|Δ|≥15" : f}<span className="n">{counts[f]}</span>
          </button>
        ))}
      </div>
    <div style={{ overflowX: "auto" }}>
      <table className="tbl">
        <thead>
          <tr>
            {th("idx", "#")}<th>question</th>{th("status", "")}
            {th("docs", "docs", "r")}{th("p", "p · market")}{th("delta", "Δ", "r")}<th className="r">out</th>{th("brier", "brier", "r")}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={8} className="empty">none</td></tr>}
          {rows.map((q) => {
            const i = qs.indexOf(q);
            const p = q.probability, m = q.market_prob_at_as_of;
            const d = p !== null && m !== null ? p - m : null;
            const isOpen = open === q.question_id;
            return (
              <Fragment key={q.question_id}>
                <tr className={`q ${isOpen ? "open" : ""} ${flash.has(q.question_id) ? "flash" : ""}`} onClick={() => setOpen(isOpen ? null : q.question_id)}>
                  <td className="qid">{String(i + 1).padStart(2, "0")}</td>
                  <td className="qtext" title={q.text}>{q.text}</td>
                  <td><span className="st" title={STATUS[q.status]}><span className={`dot ${q.status}`} /></span></td>
                  <td className="r num">{q.docs_served}{q.docs_leaked > 0 && <span className="lk"> +{q.docs_leaked}</span>}</td>
                  <td>
                    <div className="pbar">
                      <div className="track">
                        <div className="fill" style={{ width: `${(p ?? 0) * 100}%`, opacity: p === null ? 0 : 1 }} />
                        {m !== null && <div className="mk" style={{ left: `calc(${m * 100}% - 1px)` }} title={`market ${pct(m)}`} />}
                      </div>
                      <span className="num">{pct(p)}</span>
                      <span className="num dim">{pct(m)}</span>
                    </div>
                  </td>
                  <td className="r num" style={{ color: "var(--text-2)" }}>{d === null ? "–" : `${d > 0 ? "+" : ""}${(d * 100).toFixed(0)}`}</td>
                  <td className="r num">{q.outcome === null ? <span className="dim">·</span> : q.outcome ? "YES" : "NO"}</td>
                  <td className="r num">{q.outcome !== null && p !== null ? f3(brier(p, q.outcome)) : "–"}</td>
                </tr>
                {isOpen && (
                  <tr className="trace-row"><td colSpan={8} style={{ padding: 0, background: "var(--panel-2)" }}>
                    <div className="trace">
                      <div>
                        <h4>queries</h4>
                        {q.queries.length ? <ol>{q.queries.map((s, k) => <li key={k}>{s}</li>)}</ol> : <span style={{ color: "var(--text-3)" }}>none yet</span>}
                      </div>
                      <div>
                        <h4>hosts</h4>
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
    </div>
  );
}
