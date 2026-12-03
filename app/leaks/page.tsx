"use client";
import { useEffect, useState } from "react";
import { PageHead, Pick, SiteNav } from "../components/SiteNav";
import { Glyph } from "../components/Glyph";
import { errText, MODELS, modelLabel, pub, type Leaks } from "../lib/public";
import { useSets } from "../lib/useSets";
import { asOfLabel } from "../lib/format";
import "../globals.css";

const day = (s: string | null) => (s ? s.slice(0, 10) : "no date");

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

  const t = data?.totals;
  const leakedQ = data?.questions.filter((q) => q.live_post_cutoff > 0).length ?? 0;

  return (
    <div className="app sub">
      <SiteNav here="/leaks" />
      <PageHead title="Leak detector" sub="The same model on the frozen web and on the live web. Every page dated after the cutoff is a leak.">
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
              <p className="lead">This needs a done frozen run and a done live run of the same model on this set.</p>
              <a className="btn" href={`/?set=${set}`}>Open the Console</a>
            </div>
          </section>
        )}
        {data?.ready && t && (
          <>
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
              <div className="card-h"><span className="card-t">Per question</span><span className="card-d">Click a row for the leaking live pages.</span></div>
              <div className="lkq">
                <div className="lkq-r lkq-h"><span>#</span><span>Question</span><span>Frozen web</span><span>Live web</span><span className="r">Leaks</span></div>
                {data.questions.map((q, i) => {
                  const isOpen = open === q.question_id;
                  const can = q.top_live_leaks.length > 0;
                  return (
                    <div key={q.question_id} className={`lkq-item ${isOpen ? "open" : ""}`}>
                      <button className="lkq-r" onClick={() => can && setOpen(isOpen ? null : q.question_id)} aria-expanded={can ? isOpen : undefined} disabled={!can}>
                        <span className="qid">{String(i + 1).padStart(2, "0")}</span>
                        <span className="lkq-q" title={q.text}>{q.text}</span>
                        <span className="lkq-p"><Pages total={q.frozen_docs} after={q.frozen_post_cutoff} /><span className="num dim">{q.frozen_post_cutoff}/{q.frozen_docs}</span></span>
                        <span className="lkq-p"><Pages total={q.live_docs} after={q.live_post_cutoff} /><span className="num dim">{q.live_post_cutoff}/{q.live_docs}</span></span>
                        <span className={`r num ${q.live_post_cutoff ? "neg" : "dim"}`}>{q.live_post_cutoff ? <><Glyph kind="leak" />{q.live_post_cutoff}</> : "0"}</span>
                      </button>
                      {isOpen && (
                        <ul className="lkq-docs">
                          {q.top_live_leaks.map((d) => (
                            <li key={d.url}>
                              <span className="host">{d.host}</span>
                              <a href={d.url} target="_blank" rel="noopener noreferrer nofollow">{d.title ?? d.url}</a>
                              <span className="num dim" title="Published date, or the date it was read when unknown">{day(d.published_at ?? d.acquired_at)}</span>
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
