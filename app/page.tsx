"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PaymentRequired, RunMode } from "../lib/types";
import { MOCK_SET } from "./lib/mock";
import { api, MOCK, PaymentRequiredError, type RunView } from "./lib/api";
import { creditsAtLeast } from "./lib/credits";
import { PaymentDialog } from "./components/PaymentDialog";
import { QuestionCard } from "./components/QuestionCard";
import { ScorePanel } from "./components/ScorePanel";
import "./globals.css";

const SET_ID = MOCK ? MOCK_SET.id : (process.env.NEXT_PUBLIC_SET_ID ?? "demo");
const MODEL = process.env.NEXT_PUBLIC_MODEL ?? "claude-sonnet-4-5";
const REPLAY_IDS: Record<RunMode, string> = MOCK
  ? { frozen: "replay_frozen", live: "replay_live" }
  : {
      frozen: process.env.NEXT_PUBLIC_REPLAY_FROZEN_RUN ?? "",
      live: process.env.NEXT_PUBLIC_REPLAY_LIVE_RUN ?? "",
    };

export default function Home() {
  const [balance, setBalance] = useState<string>("0");
  const [mode, setMode] = useState<RunMode>("frozen");
  const [replay, setReplay] = useState(false);
  const [views, setViews] = useState<Record<RunMode, RunView | null>>({ frozen: null, live: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pay, setPay] = useState<{ info: PaymentRequired; url: string | null; runId: string } | null>(null);
  const cancelled = useRef(false);
  const asOf = views[mode]?.run.as_of ?? (MOCK ? MOCK_SET.as_of : (process.env.NEXT_PUBLIC_SET_AS_OF ?? "set by the question set"));

  const refreshBalance = useCallback(async () => {
    try { setBalance((await api.account()).balance); } catch { /* keep last value */ }
  }, []);

  useEffect(() => {
    void refreshBalance();
    const t = setInterval(refreshBalance, 1500);
    return () => clearInterval(t);
  }, [refreshBalance]);

  const refreshView = useCallback(async (m: RunMode, id: string) => {
    const v = await api.getRun(id);
    setViews((p) => ({ ...p, [m]: v }));
    return v;
  }, []);

  /** Wait until the balance covers the call, then return. */
  async function waitForPayment(need: string): Promise<boolean> {
    while (!cancelled.current) {
      await new Promise((r) => setTimeout(r, 1500));
      const a = await api.account();
      setBalance(a.balance);
      if (creditsAtLeast(a.balance, need)) return true;
    }
    return false;
  }

  async function run() {
    setError(null);
    setBusy(true);
    cancelled.current = false;
    const m = mode;
    try {
      let id: string;
      if (replay) {
        id = REPLAY_IDS[m];
        if (!id) throw new Error("No replay run id set for this mode.");
        await refreshView(m, id);
        return;
      }
      const r = await api.createRun(SET_ID, m, MODEL);
      id = r.id;
      setViews((p) => ({ ...p, [m]: null }));
      let v = await refreshView(m, id);
      for (const q of v.questions) {
        if (v.questions.find((x) => x.question_id === q.question_id)?.status === "done") continue;
        for (;;) {
          try {
            const exec = api.execute(id, q.question_id);
            const poll = setInterval(() => void refreshView(m, id), 1000);
            try { await exec; } finally { clearInterval(poll); }
            break;
          } catch (e) {
            if (!(e instanceof PaymentRequiredError)) throw e;
            setPay({ info: e.body, url: null, runId: id });
            const ok = await waitForPayment(e.body.required);
            setPay(null);
            if (!ok) return;
          }
        }
        v = await refreshView(m, id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function topUp() {
    if (!cur) return;
    try {
      const c = await api.checkout(process.env.NEXT_PUBLIC_TOPUP_PACK ?? "pack_small", cur.run.id);
      if (c.checkout_url.startsWith("https://")) window.open(c.checkout_url, "_blank", "noreferrer");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function pickPack(packId: string) {
    if (!pay) return;
    try {
      const c = await api.checkout(packId, pay.runId);
      setPay({ ...pay, url: c.checkout_url });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const cur = views[mode];
  const labels = [
    replay || cur?.replay ? ["REPLAY", "info"] : null,
    cur?.run.contaminated ? ["CONTAMINATED", "bad"] : null,
    cur?.degraded ? ["DEGRADED: date filter only", "warn"] : null,
  ].filter(Boolean) as string[][];

  return (
    <main>
      <header>
        <h1>Groundhog</h1>
        <div className="bal">Credits <b>{balance}</b></div>
        <button onClick={topUp} disabled={!cur}>Top up</button>
      </header>

      <section className="controls">
        <div>Question set <b>{SET_ID}</b></div>
        <div>as_of <b>{asOf}</b></div>
        <div className="toggle">
          <button className={mode === "frozen" ? "on" : ""} onClick={() => setMode("frozen")}>Frozen</button>
          <button className={mode === "live" ? "on" : ""} onClick={() => setMode("live")}>Control (live)</button>
        </div>
        <label><input type="checkbox" checked={replay} onChange={(e) => setReplay(e.target.checked)} /> Replay</label>
        <button className="run" onClick={run} disabled={busy}>{busy ? "Running" : "Run"}</button>
        {labels.map(([t, k]) => <span key={t} className={`tag ${k}`}>{t}</span>)}
      </section>
      {error && <p className="error">{error}</p>}

      <section className="grid">
        {cur ? cur.questions.map((q) => <QuestionCard key={q.question_id} q={q} />) : <p className="muted">Press Run to start.</p>}
      </section>

      <ScorePanel frozen={views.frozen} live={views.live} />

      {pay && pay.info.packs.length > 0 && (
        <PaymentDialog
          info={pay.info}
          waiting={pay.url}
          onPick={pickPack}
          onClose={() => { cancelled.current = true; setPay(null); }}
        />
      )}
    </main>
  );
}
