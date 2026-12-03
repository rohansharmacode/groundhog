"use client";
import type { QuestionView } from "../lib/api";
import { brier, f3, pct } from "../lib/format";

/** Same questions, frozen web against live web. Shows where the live run moved and whether leaks explain it. */
export function Compare({ frozen, live, onPick, focus }: { frozen: QuestionView[]; live: QuestionView[]; onPick: (id: string) => void; focus: string | null }) {
  if (!frozen.length || !live.length) {
    return <div className="empty">Run both the frozen and the live web to compare them question by question.</div>;
  }
  const byId = new Map(live.map((q) => [q.question_id, q]));
  const rows = frozen.map((f, i) => ({ i, f, l: byId.get(f.question_id) ?? null }));
  const moved = rows.filter((r) => r.f.probability !== null && r.l?.probability != null && Math.abs(r.f.probability - r.l.probability) >= 0.1).length;
  const leakedQ = rows.filter((r) => (r.l?.docs_leaked ?? 0) > 0).length;

  return (
    <div>
      <p className="cmp-sum">
        The live run moved <b className="num">{moved}</b> of {rows.length} forecasts by 10 points or more.
        {" "}<b className="num bad">{leakedQ}</b> live questions read pages from after the cutoff.
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="tbl compare">
          <thead><tr><th>#</th><th>question</th><th className="r">frozen</th><th className="r">live</th><th>shift</th><th className="r">market</th><th className="r">leaked</th><th className="r">out</th><th className="r">brier f / l</th></tr></thead>
          <tbody>
            {rows.map(({ i, f, l }) => {
              const pf = f.probability, pl = l?.probability ?? null;
              const d = pf !== null && pl !== null ? pl - pf : null;
              const o = f.outcome ?? l?.outcome ?? null;
              const bf = o !== null && pf !== null ? brier(pf, o) : null, bl = o !== null && pl !== null ? brier(pl, o) : null;
              return (
                <tr key={f.question_id} className={`q ${focus === f.question_id ? "open" : ""}`} onClick={() => onPick(f.question_id)}>
                  <td className="qid">{String(i + 1).padStart(2, "0")}</td>
                  <td className="qtext" title={f.text}>{f.text}</td>
                  <td className="r num">{pct(pf)}</td>
                  <td className="r num">{pct(pl)}</td>
                  <td>
                    <div className="shift">
                      <span className="mid" />
                      {d !== null && <span className={`sh-bar ${d > 0 ? "up" : "down"}`} style={{ left: d > 0 ? "50%" : `${50 + d * 50}%`, width: `${Math.abs(d) * 50}%` }} />}
                    </div>
                  </td>
                  <td className="r num dim">{pct(f.market_prob_at_as_of)}</td>
                  <td className={`r num ${(l?.docs_leaked ?? 0) > 0 ? "lk" : "dim"}`}>{l ? l.docs_leaked : "–"}</td>
                  <td className="r num">{o === null ? <span className="dim">·</span> : o ? "YES" : "NO"}</td>
                  <td className="r num nw">{f3(bf)} <span className="dim">/</span> <span className={bl !== null && bf !== null && bl < bf ? "lk" : ""}>{f3(bl)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
