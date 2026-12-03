"use client";
import { useMemo, useState } from "react";
import type { QuestionView } from "../lib/api";
import { brier, f3, pct } from "../lib/format";
import { Glyph } from "./Glyph";

type Sort = "order" | "shift" | "leak" | "gain";
const SORTS: [Sort, string][] = [["order", "Order"], ["shift", "Biggest shift"], ["leak", "Most leaks"], ["gain", "Live looks better"]];

/** Same questions, frozen web against live web. One slope per question: where the live web moved the forecast, and why. */
export function Compare({ frozen, live, onPick, focus }: { frozen: QuestionView[]; live: QuestionView[]; onPick: (id: string) => void; focus: string | null }) {
  const [sort, setSort] = useState<Sort>("order");
  const [onlyLeaked, setOnlyLeaked] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const byId = new Map(live.map((q) => [q.question_id, q]));
    return frozen.map((f, i) => {
      const l = byId.get(f.question_id) ?? null;
      const pf = f.probability, pl = l?.probability ?? null;
      const o = f.outcome ?? l?.outcome ?? null;
      const bf = o !== null && pf !== null ? brier(pf, o) : null, bl = o !== null && pl !== null ? brier(pl, o) : null;
      return { i, f, l, pf, pl, o, bf, bl, d: pf !== null && pl !== null ? pl - pf : null, leak: l?.docs_leaked ?? 0 };
    });
  }, [frozen, live]);

  const shown = useMemo(() => {
    const r = rows.filter((x) => !onlyLeaked || x.leak > 0);
    const key = (x: (typeof rows)[number]) =>
      sort === "shift" ? -Math.abs(x.d ?? 0) : sort === "leak" ? -x.leak : sort === "gain" ? -((x.bf ?? 0) - (x.bl ?? 0)) : x.i;
    return [...r].sort((a, b) => key(a) - key(b));
  }, [rows, sort, onlyLeaked]);

  if (!frozen.length || !live.length) {
    return <div className="empty">Run both the frozen and the live web to compare them question by question.</div>;
  }
  const moved = rows.filter((r) => r.d !== null && Math.abs(r.d) >= 0.1).length;
  const leakedQ = rows.filter((r) => r.leak > 0).length;
  const flattered = rows.filter((r) => r.bf !== null && r.bl !== null && r.bl < r.bf && r.leak > 0).length;

  return (
    <div className="cmp">
      <div className="cmp-kpis">
        <div><b className="num">{moved}<span>/{rows.length}</span></b><span>forecasts moved 10 points or more</span></div>
        <div className={leakedQ ? "bad" : "good"}><b className="num">{leakedQ}<span>/{rows.length}</span></b><span>live questions read pages after the cutoff</span></div>
        <div className={flattered ? "warn" : "good"}><b className="num">{flattered}</b><span>scores flattered by a leak</span></div>
      </div>
      <div className="cmp-bar">
        <div className="seg sm">{SORTS.map(([k, t]) => <button key={k} className={sort === k ? "on" : ""} onClick={() => setSort(k)}>{t}</button>)}</div>
        <label className="tog"><input type="checkbox" checked={onlyLeaked} onChange={(e) => setOnlyLeaked(e.target.checked)} /><span />Only leaked</label>
      </div>
      <div className="cmp-axis" aria-hidden><span>0%</span><span>50%</span><span>100%</span></div>
      <ul className="slopes">
        {shown.map(({ i, f, l, pf, pl, o, bf, bl, d, leak }) => {
          const isOpen = open === f.question_id;
          const m = f.market_prob_at_as_of;
          const lo = pf !== null && pl !== null ? Math.min(pf, pl) : null, hi = pf !== null && pl !== null ? Math.max(pf, pl) : null;
          const toward = d !== null && o !== null ? (d > 0) === (o === 1) : null;
          return (
            <li key={f.question_id} className={`slope ${isOpen ? "open" : ""} ${focus === f.question_id ? "focus" : ""} ${leak ? "leaky" : ""}`}>
              <button className="slope-row" onClick={() => setOpen(isOpen ? null : f.question_id)} aria-expanded={isOpen}>
                <span className="qid">{String(i + 1).padStart(2, "0")}</span>
                <span className="slope-q" title={f.text}>{f.text}</span>
                <span className="slope-track">
                  <i className="mid" />
                  {m !== null && <i className="mk" style={{ left: `${m * 100}%` }} title={`Market ${pct(m)}`} />}
                  {o !== null && <i className={`out ${o ? "yes" : "no"}`} style={{ left: `${o * 100}%` }} title={`Outcome ${o ? "YES" : "NO"}`} />}
                  {lo !== null && hi !== null && <i className={`arc ${d! > 0 ? "up" : "down"} ${leak ? "leak" : ""}`} style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />}
                  {pf !== null && <i className="pt f" style={{ left: `${pf * 100}%` }} title={`Frozen ${pct(pf)}`} />}
                  {pl !== null && <i className={`pt l ${leak ? "leak" : ""}`} style={{ left: `${pl * 100}%` }} title={`Live ${pct(pl)}`} />}
                </span>
                <span className={`slope-d num ${d === null ? "dim" : toward === null ? "" : toward ? "pos" : "neg"}`}>{d === null ? "–" : `${d > 0 ? "+" : ""}${Math.round(d * 100)}`}</span>
                <span className={`slope-lk num ${leak ? "bad" : "dim"}`} title="Live pages from after the cutoff">{leak ? <><Glyph kind="leak" />{leak}</> : "0"}</span>
              </button>
              {isOpen && (
                <div className="slope-more">
                  <dl className="slope-kv">
                    <div><dt>Frozen</dt><dd className="num">{pct(pf)}</dd></div>
                    <div><dt>Live</dt><dd className="num">{pct(pl)}</dd></div>
                    <div><dt>Market</dt><dd className="num">{pct(m)}</dd></div>
                    <div><dt>Outcome</dt><dd className="num">{o === null ? "Hidden" : o ? "YES" : "NO"}</dd></div>
                    <div><dt>Brier frozen</dt><dd className="num">{f3(bf)}</dd></div>
                    <div><dt>Brier live</dt><dd className={`num ${bl !== null && bf !== null ? (bl < bf && leak ? "warn" : bl <= bf ? "pos" : "neg") : ""}`}>{f3(bl)}</dd></div>
                  </dl>
                  <div className="slope-pages">
                    <span className="lbl">Live pages</span>
                    <span className="pages">
                      {Array.from({ length: Math.max(0, (l?.docs_served ?? 0) - leak) }, (_, k) => <i key={`b${k}`} />)}
                      <em />
                      {Array.from({ length: leak }, (_, k) => <i key={`a${k}`} className="after" />)}
                    </span>
                    <span className="dim">{(l?.docs_served ?? 0) - leak} before the cutoff, <b className="neg">{leak}</b> after</span>
                  </div>
                  <div className="slope-src">
                    <div><span className="lbl">Frozen searches</span>{f.queries.length ? f.queries.map((s, k) => <code key={k}>{s}</code>) : <span className="dim">none</span>}</div>
                    <div><span className="lbl">Live sources</span>{l?.hosts.length ? l.hosts.map((h) => <code key={h}>{h}</code>) : <span className="dim">none</span>}</div>
                  </div>
                  <button className="btn sm" onClick={() => onPick(f.question_id)}>Inspect in the table</button>
                </div>
              )}
            </li>
          );
        })}
        {shown.length === 0 && <li className="empty">No question read pages after the cutoff.</li>}
      </ul>
      <div className="cmp-legend"><span><i className="pt f" />frozen</span><span><i className="pt l" />live</span><span><i className="pt l leak" />live, leaked</span><span><i className="mk" />market</span><span><i className="out yes" />outcome</span></div>
    </div>
  );
}
