"use client";
import { useEffect, useMemo, useState } from "react";
import { PageHead, Pick, SiteNav } from "../components/SiteNav";
import { Glyph } from "../components/Glyph";
import { errText, MODELS, modelLabel, pub, type LeakQuestion, type Leaks } from "../lib/public";
import { useSets } from "../lib/useSets";
import { asOfLabel, pct } from "../lib/format";
import "../globals.css";

const day = (s: string | null) => (s ? s.slice(0, 10) : "no date");
const n3 = (x: number | null | undefined) => (x == null ? "–" : x.toFixed(3));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const outcomeText = (o: 0 | 1 | null | undefined) => (o == null ? "–" : o === 1 ? "Yes" : "No");
/** How much closer to the outcome the live forecast is than the frozen one. Null when a value is missing. */
function shift(q: LeakQuestion): number | null {
  if (q.outcome == null || q.frozen_prob == null || q.live_prob == null) return null;
  return Math.abs(q.outcome - q.frozen_prob) - Math.abs(q.outcome - q.live_prob);
}

/** One square per page served. Grey before the cutoff, red after it. */
function Pages({ total, after }: { total: number; after: number }) {
  return (
    <span className="pages" aria-label={`${total} pages, ${after} after the cutoff`}>
      {Array.from({ length: Math.max(0, total - after) }, (_, k) => <i key={`b${k}`} />)}
      {after > 0 && <em />}
      {Array.from({ length: after }, (_, k) => <i key={`a${k}`} className="after" />)}
    </span>
  );
}

export default function LeaksPage() {
  const { set, choose, options, err: setErr } = useSets();
  const [model, setModel] = useState<string>("");
  const [data, setData] = useState<Leaks | null>(null);
  const [err, setErr2] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!set) return;
    setData(null); setErr2(null); setOpen(null);
    pub.leaks(set, model || undefined).then(setData).catch((e) => setErr2(errText(e)));
  }, [set, model]);

  // The question where the live forecast moved most toward the outcome, among those that read leaks.
  const topId = useMemo(() => {
    let best: { id: string; d: number } | null = null;
    for (const q of data?.questions ?? []) {
      const d = shift(q);
      if (d !== null && d > 0 && q.top_live_leaks.length > 0 && (!best || d > best.d)) best = { id: q.question_id, d };
    }
    return best?.id ?? null;
  }, [data]);
  useEffect(() => { setOpen(topId); }, [topId]);

  const t = data?.totals;
  const fb = data?.frozen_brier ?? null, lb = data?.live_brier ?? null;
  const gain = fb !== null && lb !== null ? fb - lb : null;
  const leakedQ = data?.questions.filter((q) => q.live_post_cutoff > 0).length ?? 0;

  return (
    <div className="app sub">
      <SiteNav here="/leaks" />
      <PageHead title="Leak detector" sub="The same model on the frozen web and on the live web. Every page captured after the cutoff is a leak.">
        <Pick label="Set" value={set} options={options} onChange={choose} />
        <Pick label="Model" value={model} options={[["", "Latest pair"], ...MODELS.map((m) => [m, modelLabel(m)] as [string, string])]} onChange={setModel} />
      </PageHead>
      <main className="page">
        {(err || setErr) && <div className="err">{err ?? setErr}</div>}
        {!data && !err && <section className="card"><div className="card-c empty">Loading…</div></section>}
        {data && !data.ready && (
          <section className="card">
            <div className="card-h"><span className="card-t">No pair yet</span></div>
            <div className="card-c">
              <p className="lead">This page compares one model on the frozen web and on the live web. It shows both Brier scores, every forecast against the outcome, and the pages the live run read that were captured after the cutoff.</p>
              <p className="lead">It needs a finished frozen run and a finished live run of the same model on this set. None exists yet.</p>
              <a className="btn" href={`/?set=${set}`}>Open the Console</a>
            </div>
          </section>
        )}
        {data?.ready && t && (
          <>
            {gain !== null && (
              <section className="card">
                <div className="card-h"><span className="card-t">Score on each web</span><span className="card-d">Brier score, lower is better. 0.25 is a coin flip.</span></div>
                <div className="cmp-kpis lk-kpis">
                  <div><b className="num">{n3(fb)}</b><span>Frozen web: the honest score</span></div>
                  <div className={t.live_post_cutoff ? "warn" : ""}><b className="num">{n3(lb)}</b><span>Live web{t.live_post_cutoff ? ": inflated by leaked pages" : ""}</span></div>
                  <div><b className="num">{n3(data.market_brier)}</b><span>Market price at the cutoff</span></div>
                </div>
                <p className="lead lk-say">
                  {t.live_post_cutoff === 0
                    ? `On the live web the same model scores ${n3(lb)}, on the frozen web ${n3(fb)}. It read no pages captured after the cutoff.`
                    : gain === 0
                    ? `On the live web the same model scores ${n3(lb)}, the same as on the frozen web. It still read ${plural(t.live_post_cutoff, "page")} captured after the cutoff. The frozen score is the honest one.`
                    : gain > 0
                    ? `On the live web the same model scores ${n3(lb)}, ${gain.toFixed(3)} better than on the frozen web, because it read ${plural(t.live_post_cutoff, "page")} captured after the cutoff. The frozen score is the honest one.`
                    : `On the live web the same model scores ${n3(lb)}, ${(-gain).toFixed(3)} worse than on the frozen web. It still read ${plural(t.live_post_cutoff, "page")} captured after the cutoff, so do not trust the live score. The frozen score is the honest one.`}
                </p>
              </section>
            )}
            <section className="card">
              <div className="card-h">
                <span className="card-t">{modelLabel(data.model ?? "")}</span>
                <span className="card-d">Cutoff {data.as_of ? asOfLabel(data.as_of) : "–"}</span>
                <span className="spacer" />
                {data.frozen_share_id && <a className="lnk" href={`/r/${data.frozen_share_id}`}>Frozen report</a>}
                {data.live_share_id && <a className="lnk" href={`/r/${data.live_share_id}`}>Live report</a>}
              </div>
              <div className="cmp-kpis lk-kpis">
                <div className={t.frozen_post_cutoff ? "bad" : ""}><b className="num">{t.frozen_post_cutoff}<span>/{t.frozen_docs}</span></b><span>frozen pages after the cutoff</span></div>
                <div className={t.live_post_cutoff ? "bad" : ""}><b className="num">{t.live_post_cutoff}<span>/{t.live_docs}</span></b><span>live pages after the cutoff</span></div>
                <div className={leakedQ ? "warn" : ""}><b className="num">{leakedQ}<span>/{data.questions.length}</span></b><span>questions that read a leak on the live web</span></div>
              </div>
            </section>
            <section className="card">
              <div className="card-h"><span className="card-t">Per question</span><span className="card-d">Forecast = chance of Yes. Click a row for the live pages captured after the cutoff.</span></div>
              <div className="lkq">
                <div className="lkq-r lkq-h"><span>#</span><span>Question</span><span className="lkq-f">Frozen</span><span className="lkq-f">Live</span><span className="lkq-f">Outcome</span><span className="lkq-p">Frozen web</span><span className="lkq-p">Live web</span><span className="r">Leaks</span></div>
                {data.questions.map((q, i) => {
                  const isOpen = open === q.question_id;
                  const can = q.top_live_leaks.length > 0;
                  return (
                    <div key={q.question_id} className={`lkq-item ${isOpen ? "open" : ""}`}>
                      <button className="lkq-r" onClick={() => can && setOpen(isOpen ? null : q.question_id)} aria-expanded={can ? isOpen : undefined} disabled={!can}>
                        <span className="qid">{String(i + 1).padStart(2, "0")}</span>
                        <span className="lkq-q" title={q.text}>{q.text}{q.question_id === topId && <span className="tag warn lkq-top">Largest shift</span>}</span>
                        <span className="lkq-f num">{pct(q.frozen_prob)}</span>
                        <span className="lkq-f num">{pct(q.live_prob)}</span>
                        <span className="lkq-f num">{outcomeText(q.outcome)}</span>
                        <span className="lkq-p"><Pages total={q.frozen_docs} after={q.frozen_post_cutoff} /><span className="num dim">{q.frozen_post_cutoff}/{q.frozen_docs}</span></span>
                        <span className="lkq-p"><Pages total={q.live_docs} after={q.live_post_cutoff} /><span className="num dim">{q.live_post_cutoff}/{q.live_docs}</span></span>
                        <span className={`r num ${q.live_post_cutoff ? "neg" : "dim"}`}>{q.live_post_cutoff ? <><Glyph kind="leak" />{q.live_post_cutoff}</> : "0"}</span>
                      </button>
                      {isOpen && (
                        <ul className="lkq-docs">
                          <li className="lkq-fc"><span>Frozen {pct(q.frozen_prob)}, live {pct(q.live_prob)}, outcome {outcomeText(q.outcome)}</span></li>
                          {q.top_live_leaks.map((d) => (
                            <li key={d.url}>
                              <span className="host">{d.host}</span>
                              <a href={d.url} target="_blank" rel="noopener noreferrer nofollow">{d.title ?? d.url}</a>
                              <span className="num dim" title="Published date, or the capture date when unknown">{day(d.published_at ?? d.acquired_at)}</span>
                              <span className="num dim">served {d.times_served}×</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
