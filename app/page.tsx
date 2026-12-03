"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { PaymentRequired, RunMode } from "../lib/types";
import { MOCK_SET } from "./lib/mock";
import { api, MOCK, PaymentRequiredError, RetryableError, type RunView } from "./lib/api";
import { creditsAtLeast } from "./lib/credits";
import { dur, pct, STUB_MODEL_ID } from "./lib/format";
import { PaymentDialog } from "./components/PaymentDialog";
import { QuestionTable } from "./components/QuestionTable";
import { ScorePanel } from "./components/ScorePanel";
import { ForecastChart, type BurnMark, type BurnPoint } from "./components/Charts";
import { CreditMeter } from "./components/CreditMeter";
import { Glyph, type GlyphKind } from "./components/Glyph";
import { EventLog, type LogLine } from "./components/EventLog";
import { CommandPalette, type Command } from "./components/CommandPalette";
import { Timeline, type Span } from "./components/Timeline";
import { Toasts, type Toast } from "./components/Toasts";
import { Wall } from "./components/Wall";
import { Inspector } from "./components/Inspector";
import { Compare } from "./components/Compare";
import { CreditLedger, RunHistory } from "./components/Ledger";
import { Shortcuts } from "./components/Shortcuts";
import { gate, historyEntry, ledger, toCsv, upsertHistory, type HistoryEntry } from "./lib/derive";
import { Num } from "./lib/useTween";
import { Pick, SiteNav } from "./components/SiteNav";
import { errText, MODELS, modelLabel, pub, setLabel } from "./lib/public";
import { useSets } from "./lib/useSets";
import "./globals.css";

const MODEL0 = process.env.NEXT_PUBLIC_MODEL ?? "claude-haiku-5-5";
const MODEL_KEY = "groundhog.model";
const REPLAY_IDS: Record<RunMode, string> = MOCK
  ? { frozen: "replay_frozen", live: "replay_live" }
  : {
      frozen: process.env.NEXT_PUBLIC_REPLAY_FROZEN_RUN ?? "",
      live: process.env.NEXT_PUBLIC_REPLAY_LIVE_RUN ?? "",
    };

export default function Home() {
  const sets = useSets();
  // Mock runs always use the demo set, so the picker shows only that set in mock mode.
  const SET_ID = MOCK ? MOCK_SET.id : sets.set;
  const setOptions: [string, string][] = MOCK ? [[MOCK_SET.id, MOCK_SET.label ?? MOCK_SET.id]] : sets.options;
  const [MODEL, setModelState] = useState<string>(MODEL0);
  useEffect(() => { const m = localStorage.getItem(MODEL_KEY); if (m && (MODELS as readonly string[]).includes(m)) setModelState(m); }, []);
  const setModel = (m: string) => { setModelState(m); try { localStorage.setItem(MODEL_KEY, m); } catch { /* private mode */ } };
  const [balance, setBalance] = useState<string>("0");
  const [mode, setMode] = useState<RunMode>("frozen");
  const [tab, setTab] = useState<RunMode>("frozen");
  const [replay, setReplay] = useState(false);
  const [views, setViews] = useState<Record<RunMode, RunView | null>>({ frozen: null, live: null });
  const [busy, setBusy] = useState(false);
  /** The web of the run in progress. The header toggle can change while it runs. */
  const [runM, setRunM] = useState<RunMode>("frozen");
  const [error, setError] = useState<string | null>(null);
  const [pay, setPay] = useState<{ info: PaymentRequired; url: string | null; runId: string } | null>(null);
  const [burn, setBurn] = useState<BurnPoint[]>([]);
  const [marks, setMarks] = useState<BurnMark[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  const [started, setStarted] = useState<Record<RunMode, number | null>>({ frozen: null, live: null });
  const [ended, setEnded] = useState<Record<RunMode, number | null>>({ frozen: null, live: null });
  const [now, setNow] = useState(() => Date.now());
  const cancelled = useRef(false);
  const prevViews = useRef<Record<RunMode, RunView | null>>({ frozen: null, live: null });
  const [spans, setSpans] = useState<Record<RunMode, Record<string, Span>>>({ frozen: {}, live: {} });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [cmdk, setCmdk] = useState(false);
  const [focusQ, setFocusQ] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const toastId = useRef(0);
  /** Packs from the last 402 body. The server lists packs only there. */
  const lastPacks = useRef<PaymentRequired["packs"]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [introOpen, setIntroOpen] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const checkoutReturn = useRef(false);
  const restoredFor = useRef("");
  const [query, setQuery] = useState("");
  const [keysOpen, setKeysOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let h: HistoryEntry[] = [];
    try { const x = JSON.parse(localStorage.getItem("groundhog.history") ?? "[]"); if (Array.isArray(x)) h = x; } catch { /* ignore */ }
    setHistory(h);
    try { setIntroOpen(localStorage.getItem("groundhog.intro") !== "off"); } catch { setIntroOpen(true); }
    // A checkout return restores its own run.
    checkoutReturn.current = !!new URL(window.location.href).searchParams.get("checkout_id");
    setHistoryReady(true);
  }, []);
  // Restore the newest frozen and live run of the picked set, once per set. Runs of another set are left in history.
  useEffect(() => {
    if (!historyReady || !SET_ID || checkoutReturn.current || restoredFor.current === SET_ID) return;
    restoredFor.current = SET_ID;
    let alive = true;
    void (async () => {
      let newest: RunMode | null = null;
      for (const m of ["frozen", "live"] as const) {
        const cands = history.filter((e) => e.mode === m && !e.replay && (!e.set_id || e.set_id === SET_ID)).slice(0, 4);
        for (const e of cands) {
          try {
            const v = await api.getRun(e.id);
            if (v.run.set_id !== SET_ID) continue;
            if (!alive) return;
            prevViews.current[m] = v;
            setViews((p) => (p[m] ? p : { ...p, [m]: v }));
            if (!newest) newest = m;
            break;
          } catch { /* the run is gone, keep the history row */ }
        }
      }
      if (newest && alive) { setTab(newest); setMode(newest); }
    })();
    return () => { alive = false; };
  }, [historyReady, SET_ID, history]);
  useEffect(() => { try { localStorage.setItem("groundhog.history", JSON.stringify(history)); } catch { /* ignore */ } }, [history]);

  const toast = useCallback((lv: Toast["lv"], title: string, body?: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, lv, title, body }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);

  const push = useCallback((lv: LogLine["lv"], msg: string) => {
    setLog((l) => [...l.slice(-400), { t: Date.now(), lv, msg }]);
  }, []);

  const refreshBalance = useCallback(async () => {
    try {
      const b = (await api.account()).balance;
      setBalance(b);
      const v = Number(b);
      if (Number.isFinite(v)) setBurn((p) => [...p.slice(-600), { t: Date.now(), v }]);
    } catch { /* keep last value */ }
  }, []);

  useEffect(() => {
    void refreshBalance();
    const t = setInterval(refreshBalance, 1500);
    return () => clearInterval(t);
  }, [refreshBalance]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** Turn the difference between two polls into log lines. */
  const diffLog = useCallback((m: RunMode, v: RunView) => {
    const old = prevViews.current[m];
    const tag = m === "frozen" ? "frozen" : "control";
    const before = new Map(old?.questions.map((q) => [q.question_id, q]) ?? []);
    const t = Date.now();
    setSpans((prev) => {
      const cur = { ...prev[m] };
      for (const q of v.questions) {
        const sp = cur[q.question_id];
        if (!sp && q.status !== "queued") cur[q.question_id] = { s: t, e: q.status === "done" || q.status === "error" ? t : null };
        else if (sp && sp.e === null && (q.status === "done" || q.status === "error")) cur[q.question_id] = { ...sp, e: t };
      }
      return { ...prev, [m]: cur };
    });
    for (const q of v.questions) {
      const o = before.get(q.question_id);
      for (const s of q.queries.slice(o?.queries.length ?? 0)) push("dbg", `[${tag}] ${q.question_id} web_search "${s}"`);
      if (q.docs_served > (o?.docs_served ?? 0)) push("dbg", `[${tag}] ${q.question_id} served ${q.docs_served - (o?.docs_served ?? 0)} docs`);
      if (q.docs_leaked > (o?.docs_leaked ?? 0)) push(m === "frozen" ? "err" : "warn", `[${tag}] ${q.question_id} ${q.docs_leaked - (o?.docs_leaked ?? 0)} doc(s) after cutoff${m === "frozen" ? ", dropped" : ""}`);
      if (q.probability !== null && o?.probability == null) push("info", `[${tag}] ${q.question_id} forecast p=${q.probability.toFixed(2)} market=${pct(q.market_prob_at_as_of)}`);
      if (o && o.status !== q.status) push(q.status === "error" ? "err" : q.status === "paused_payment" ? "warn" : "dbg", `[${tag}] ${q.question_id} ${o.status} -> ${q.status}`);
    }
    if (v.score && !old?.score) toast("info", `${tag === "frozen" ? "Frozen" : "Live"} run done`, `Brier ${v.score.brier_agent_all.toFixed(3)} · leaked ${v.score.docs_leaked} of ${v.score.docs_served} docs`);
    if (v.score && !old?.score) push("info", `[${tag}] run done. brier=${v.score.brier_agent_all.toFixed(3)} n=${v.score.n_all} leaked=${v.score.docs_leaked}/${v.score.docs_served}`);
    prevViews.current[m] = v;
  }, [push, toast]);

  const refreshView = useCallback(async (m: RunMode, id: string) => {
    const v = await api.getRun(id);
    diffLog(m, v);
    setViews((p) => ({ ...p, [m]: v }));
    setHistory((h) => upsertHistory(h, historyEntry(v, Date.now())));
    return v;
  }, [diffLog]);
  // A run restored while it was still going has no poll of its own: refresh it until it finishes, so the counters do not freeze.
  useEffect(() => {
    if (busy) return;
    const open = (["frozen", "live"] as const).filter((m) => { const v = views[m]; return v && !v.replay && v.run.status === "running"; });
    if (!open.length) return;
    const t = setInterval(() => { for (const m of open) { const v = views[m]; if (v) void refreshView(m, v.run.id).catch(() => {}); } }, 4000);
    return () => clearInterval(t);
  }, [busy, views, refreshView]);

  /** Wait until the balance covers the call, then return. */
  async function waitForPayment(need: string): Promise<boolean> {
    while (!cancelled.current) {
      // Check for Cancel often, so the banner updates at once.
      for (let i = 0; i < 5 && !cancelled.current; i++) await new Promise((r) => setTimeout(r, 300));
      if (cancelled.current) break;
      const a = await api.account();
      setBalance(a.balance);
      if (creditsAtLeast(a.balance, need)) return true;
    }
    return false;
  }

  /** Start a run, or resume an existing one (after a CREEM checkout redirect). */
  async function run(resume?: { id: string; mode: RunMode }) {
    if (busy) return;
    setError(null);
    setBusy(true);
    cancelled.current = false;
    const m = resume?.mode ?? mode;
    setRunM(m);
    if (resume) setMode(m);
    setTab(m);
    try {
      let id: string;
      if (replay && !resume) {
        id = REPLAY_IDS[m];
        if (!id) throw new Error("No replay run id set for this mode.");
        prevViews.current[m] = null;
        push("info", `[replay] load ${id}`);
        await refreshView(m, id);
        return;
      }
      if (resume) {
        id = resume.id;
        push("info", `resume ${id}`);
      } else {
        push("info", `POST /v1/runs set=${SET_ID} mode=${m} model=${MODEL}`);
        const r = await api.createRun(SET_ID, m, MODEL);
        id = r.id;
        push("info", `run ${id} created. as_of=${r.as_of}${r.contaminated ? " CONTAMINATED" : ""}${r.model === STUB_MODEL_ID ? " model=stub (not a real result)" : ""}`);
      }
      prevViews.current[m] = null;
      setViews((p) => ({ ...p, [m]: null }));
      setStarted((p) => ({ ...p, [m]: Date.now() }));
      setSpans((p) => ({ ...p, [m]: {} }));
      setEnded((p) => ({ ...p, [m]: null }));
      setMarks((p) => [...p, { t: Date.now(), kind: "start" }]);
      let v = await refreshView(m, id);
      for (const q of v.questions) {
        if (cancelled.current) break;
        if (v.questions.find((x) => x.question_id === q.question_id)?.status === "done") continue;
        let retries = 0;
        for (;;) {
          try {
            push("dbg", `POST execute ${q.question_id}`);
            const exec = api.execute(id, q.question_id);
            const poll = setInterval(() => void refreshView(m, id).catch(() => {}), 1000);
            try { await exec; } finally { clearInterval(poll); }
            break;
          } catch (e) {
            if (e instanceof RetryableError && retries < 3) {
              retries++;
              push("warn", `503 on ${q.question_id}. retry ${retries}/3 in ${e.retryAfter}s`);
              await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
              continue;
            }
            if (!(e instanceof PaymentRequiredError)) throw e;
            push("warn", `402 payment_required on ${q.question_id}. balance=${e.body.balance} required=${e.body.required}`);
            setMarks((p) => [...p, { t: Date.now(), kind: "pause" }]);
            toast("warn", "Run paused: 402 payment required", `Balance ${e.body.balance}, next call needs ${e.body.required}`);
            lastPacks.current = e.body.packs;
            setPay({ info: e.body, url: null, runId: id });
            const ok = await waitForPayment(e.body.required);
            setPay(null);
            if (!ok) { push("warn", "run cancelled by user"); return; }
            push("info", `credits granted. resume ${q.question_id}`);
            setMarks((p) => [...p, { t: Date.now(), kind: "topup" }]);
            toast("info", "Credits granted", "The run resumes.");
          }
        }
        v = await refreshView(m, id);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      push("err", msg);
      setError(msg);
    } finally {
      setEnded((p) => ({ ...p, [m]: Date.now() }));
      setBusy(false);
    }
  }

  // Back from CREEM checkout: /?run=<id>&checkout_id=<ch_...>&order_id=... Confirm once, then resume the run.
  const confirmed = useRef(false);
  useEffect(() => {
    if (confirmed.current) return;
    const u = new URL(window.location.href);
    const cid = u.searchParams.get("checkout_id");
    if (!cid) return;
    confirmed.current = true;
    const runId = u.searchParams.get("run");
    for (const k of ["checkout_id", "order_id", "customer_id", "product_id", "subscription_id", "request_id", "signature", "run"]) u.searchParams.delete(k);
    window.history.replaceState(null, "", u.pathname + (u.search ? u.search : "") + u.hash);
    void (async () => {
      try {
        const r = await api.confirmCheckout(cid);
        setBalance(r.balance);
        push("info", `checkout ${cid} confirmed. balance=${r.balance}`);
        toast("info", "Payment confirmed", `Balance ${r.balance} credits.`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        push("err", `checkout confirm failed: ${msg}`);
        toast("err", "Could not confirm the payment", msg);
      }
      await refreshBalance();
      if (!runId) return;
      try {
        const v = await api.getRun(runId);
        if (v.run.status === "done") { prevViews.current[v.run.mode] = v; setViews((p) => ({ ...p, [v.run.mode]: v })); setTab(v.run.mode); setMode(v.run.mode); return; }
        await runRef.current({ id: runId, mode: v.run.mode });
      } catch (e) {
        toast("err", "Could not resume the run", e instanceof Error ? e.message : String(e));
      }
    })();
  }, [push, toast, refreshBalance]);

  // Ctrl or Cmd + Enter starts a run. Ctrl or Cmd + K opens the command palette.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void runRef.current();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCmdk((o) => !o); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // A run started from the palette must use the mode chosen in the same action.
  const pendingRun = useRef(false);
  useEffect(() => { if (pendingRun.current) { pendingRun.current = false; void runRef.current(); } }, [mode]);
  function runMode(m: RunMode) { if (m === mode) void runRef.current(); else { pendingRun.current = true; setMode(m); } }

  async function topUp() {
    const target = views[tab] ?? views.frozen ?? views.live;
    if (!target) return;
    try {
      const c = await api.checkout(process.env.NEXT_PUBLIC_TOPUP_PACK ?? lastPacks.current[0]?.id ?? "pack_1k", target.run.id);
      push("info", "checkout created");
      if (MOCK) toast("info", "Mock checkout", "1,000 test credits arrive in a few seconds.");
      else if (c.checkout_url.startsWith("https://")) window.open(c.checkout_url, "_blank", "noreferrer");
      else setError("Checkout did not return a valid link.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function pickPack(packId: string) {
    if (!pay) return;
    try {
      const c = await api.checkout(packId, pay.runId);
      push("info", `checkout created for ${packId}. waiting for webhook`);
      setPay({ ...pay, url: c.checkout_url });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const cur = views[tab];
  const other: RunMode = tab === "frozen" ? "live" : "frozen";
  const qs = gate(cur);
  const qsOther = gate(views[other]);
  const asOf = cur?.run.as_of ?? views.frozen?.run.as_of ?? views.live?.run.as_of ?? (MOCK ? MOCK_SET.as_of : (sets.sets.find((x) => x.set_id === SET_ID)?.as_of ?? process.env.NEXT_PUBLIC_SET_AS_OF ?? "2026-09-01T00:00:00Z"));
  const done = qs.filter((q) => q.status === "done").length;
  const served = qs.reduce((s, q) => s + q.docs_served, 0);
  const leaked = qs.reduce((s, q) => s + q.docs_leaked, 0);
  const calls = qs.reduce((s, q) => s + q.queries.length, 0);
  const paused = qs.some((q) => q.status === "paused_payment") || (pay !== null && pay.runId === cur?.run.id);
  const st = started[tab];
  const elapsed = st ? (ended[tab] ?? now) - st : null;
  const elapsedText = elapsed === null ? "–" : dur(elapsed);
  const stub = cur?.run.model === STUB_MODEL_ID;
  const runStatus = paused ? "paused" : cur?.run.status ?? "idle";
  const score = cur?.score ?? null;

  // Burn rate over the last 30 s, credits per minute.
  const recent = burn.filter((p) => p.t > now - 30_000);
  const rate = recent.length > 1 ? Math.max(0, ((recent[0]!.v - recent[recent.length - 1]!.v) / (recent[recent.length - 1]!.t - recent[0]!.t)) * 60_000) : 0;
  // The balance is shared by the account, so show the burn rate only while this tab's run is active.
  const runRate = busy && mode === tab ? rate : 0;
  const balNum = Number(balance);
  const rows = ledger(burn);
  /** Reference for the meter: the highest balance seen, so a fresh top up reads as full. */
  const creditFull = Math.max(1, Number.isFinite(balNum) ? balNum : 0, ...burn.map((p) => p.v));

  const labels: [string, string, string?][] = [];
  if (replay || cur?.replay) labels.push(["REPLAY", "accent"]);
  if (MOCK) labels.push(["Mock data", "warn"]);
  if (stub) labels.push(["Stub model, not a real result", "bad"]);
  if (cur?.run.contaminated) labels.push(["Contaminated: the model may have seen the answers", "bad", "Model trained after this cutoff: it may already know the answers."]);
  if (cur?.degraded) labels.push(["Degraded: date filter only", "warn"]);

  // Selected question. Falls back to the running one, then the first.
  const selId = focusQ ?? qs.find((q) => q.status === "running")?.question_id ?? qs[0]?.question_id ?? null;
  const selIdx = qs.findIndex((q) => q.question_id === selId);
  const sel = selIdx >= 0 ? qs[selIdx]! : null;
  const selOther = sel ? qsOther.find((q) => q.question_id === sel.question_id) ?? null : null;

  function step(d: 1 | -1) {
    if (!qs.length) return;
    const n = (Math.max(0, selIdx) + d + qs.length) % qs.length;
    const id = qs[n]!.question_id;
    setFocusQ(id);
    document.querySelector(`tr[data-q="${id}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function exportCsv() {
    if (!cur) return;
    const url = URL.createObjectURL(new Blob([toCsv(cur)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${cur.run.id}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    push("info", `exported ${cur.run.id}.csv`);
  }

  async function loadRun(e: HistoryEntry) {
    if (busy) return;
    try {
      const v = await api.getRun(e.id);
      if (SET_ID && v.run.set_id !== SET_ID) { toast("warn", "This run is from another question set", "Pick that set first, then load the run."); return; }
      prevViews.current[e.mode] = v;
      setViews((p) => ({ ...p, [e.mode]: v }));
      setHistory((h) => upsertHistory(h, historyEntry(v, Date.now())));
      setMode(e.mode); setTab(e.mode);
      push("info", `loaded ${e.id}`);
    } catch (err) {
      toast("warn", "Could not load that run", err instanceof Error ? err.message : String(err));
    }
  }

  const pickMode = (m: RunMode) => { setMode(m); setTab(m); };
  const goCompare = () => document.getElementById("compare")?.scrollIntoView({ behavior: "smooth" });

  const commands: Command[] = [
    { id: "run-f", group: "Run", label: "Run frozen backtest", hint: "r", run: () => runMode("frozen"), disabled: busy },
    { id: "run-l", group: "Run", label: "Run live backtest", hint: "live web", run: () => runMode("live"), disabled: busy },
    { id: "replay", group: "Run", label: replay ? "Turn replay off" : "Turn replay on", run: () => setReplay((r) => !r) },
    { id: "tab-f", group: "View", label: "Show frozen run", hint: "f", run: () => pickMode("frozen") },
    { id: "tab-l", group: "View", label: "Show live run", hint: "l", run: () => pickMode("live") },
    { id: "cmp", group: "View", label: "Compare frozen and live", hint: "c", run: goCompare },
    { id: "log", group: "View", label: "Toggle event log", hint: "g", run: () => setLogOpen((o) => !o) },
    { id: "csv", group: "Data", label: "Export questions as CSV", hint: "e", run: exportCsv, disabled: !cur },
    { id: "keys", group: "View", label: "Keyboard shortcuts", hint: "?", run: () => setKeysOpen(true) },
    { id: "topup", group: "Billing", label: "Top up credits", hint: "CREEM checkout", run: () => void topUp(), disabled: !cur },
    { id: "clear", group: "View", label: "Clear event log", run: () => setLog([]) },
    ...history.map((e) => ({ id: `h-${e.id}`, group: "Runs", label: `Load ${e.id}`, hint: e.mode, run: () => void loadRun(e), disabled: busy })),
    ...qs.map((q) => ({ id: `q-${q.question_id}`, group: "Questions", label: q.text, hint: q.question_id, run: () => { setFocusQ(q.question_id); document.querySelector(`tr[data-q="${q.question_id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); } })),
  ];

  // Single-key shortcuts. Ignored while typing or when a dialog is open.
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (e.key === "Escape") { if (t === searchRef.current) { setQuery(""); t?.blur(); } setKeysOpen(false); setFocusQ(null); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || cmdk || pay) return;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const k = e.key;
    if (k === "?") setKeysOpen((o) => !o);
    else if (k === "/") { e.preventDefault(); searchRef.current?.focus(); }
    else if (k === "j" || k === "ArrowDown") { if (qs.length) { e.preventDefault(); step(1); } }
    else if (k === "k" || k === "ArrowUp") { if (qs.length) { e.preventDefault(); step(-1); } }
    else if (k === "r") void runRef.current();
    else if (k === "f") pickMode("frozen");
    else if (k === "l") pickMode("live");
    else if (k === "c") goCompare();
    else if (k === "e") exportCsv();
    else if (k === "g") setLogOpen((o) => !o);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const active = busy && mode === tab;
  const last = log[log.length - 1];
  const leakPct = served ? Math.round((leaked / served) * 100) : 0;
  const spentLive = st ? rows.filter((r) => r.delta < 0 && r.t >= st && r.t <= (ended[tab] ?? now)).reduce((s, r) => s - r.delta, 0) : null;
  const otherName = other === "frozen" ? "Frozen run" : "Live run";

  const bm = score?.brier_market ?? null;
  const diff = score && bm !== null ? bm - score.brier_agent_all : null;
  const metrics: { k: string; v: React.ReactNode; s?: React.ReactNode; cls?: string; tip: string }[] = [
    { k: "Answered", v: <><Num value={done} /><span className="of">/{qs.length || "–"}</span></>, tip: "Questions the agent has answered in this run." },
    { k: "Brier score", v: score ? <Num value={score.brier_agent_all} digits={3} ms={900} /> : "–", tip: "Average squared error of the forecasts. 0 is perfect, 0.25 is a coin flip. Lower is better.",
      s: diff === null ? (score ? `n ${score.n_all}` : "Shown when the run is done") : leaked > 0 ? "Not trusted: read pages after the cutoff" : diff >= 0 ? `${diff.toFixed(3)} better than market` : `${(-diff).toFixed(3)} worse than market`,
      cls: diff === null ? "" : leaked > 0 ? "warn" : diff >= 0 ? "good" : "bad" },
    { k: "Market Brier", v: bm !== null ? bm.toFixed(3) : "–", s: score ? `${score.n_market} ${score.n_market === 1 ? "question" : "questions"} with a price` : "The baseline to beat", tip: "Brier score of the prediction market price at the cutoff. The agent should beat this." },
    { k: "Beat market", v: score ? `${score.beat_market_count}/${score.n_market}` : "–", s: score ? (leaked > 0 ? "Inflated by leaked pages" : "closer to the outcome") : "Shown when the run is done", tip: "Questions where the agent was closer to the outcome than the market.",
      cls: score && score.n_market ? (leaked > 0 ? "warn" : score.beat_market_count * 2 >= score.n_market ? "good" : "bad") : "" },
    { k: "Pages after cutoff", v: <Num value={leaked} />, tip: "Pages the agent read that were captured after the cutoff. On the frozen web this must be 0.",
      s: served ? (leaked > 0 ? `${leakPct}% of ${served} ${served === 1 ? "page" : "pages"} leaked` : `0 of ${served} ${served === 1 ? "page" : "pages"}, sealed`) : "Should stay at 0",
      cls: served ? (leaked > 0 ? "bad" : "good") : "" },
    { k: "Pages read", v: <Num value={served} />, s: `${calls} ${calls === 1 ? "search" : "searches"} asked`, tip: "Search results and pages served to the agent. Only searches and read_pages pages are billed, so this is more than credits spent. The search count includes calls that were rejected." },
    { k: "Elapsed", v: elapsedText, s: runRate > 0 ? `${runRate.toFixed(0)} credits a minute` : "idle", tip: "Wall time of this run and the current credit burn rate.", cls: runRate > 0 ? "live" : "" },
    { k: "Credits spent", v: score ? <Num value={score.credits_spent} /> : spentLive !== null ? <Num value={spentLive} /> : "–", s: score ? "$" + Number(score.keenable_cost_usd).toFixed(3) + " search cost" : spentLive !== null ? "so far, from the balance" : "1 credit per search or page", tip: "Credits billed for settled calls: 1 per search and 1 per page read with read_pages. Search results are not billed, and rejected or failed calls are not charged." },
    { k: "Balance", v: Number.isFinite(balNum) ? <Num value={balNum} /> : balance, s: balNum <= 0 ? "Empty. Top up to run" : balNum < 20 ? "Low. Top up soon" : "Enough to run", tip: "Prepaid credits left on the account.",
      cls: balNum <= 0 ? "bad" : balNum < 20 ? "warn" : "good" },
  ];

  // Next step: one plain sentence and one button, so the flow run, pay, resume, compare is obvious.
  // A frozen and a live run compare only when they share model and set (same rule as the leak pair in lib/features-api.ts).
  const paired = !!views.frozen && !!views.live && views.frozen.run.model === views.live.run.model && views.frozen.run.set_id === views.live.run.set_id;
  const mismatch = !!views.frozen && !!views.live && !paired;
  const fz = views.frozen?.run.status === "done", lv = views.live?.run.status === "done" && !mismatch;
  type Next = { tone: "good" | "bad" | "warn" | "info"; step: number; title: string; body: string; act?: { label: string; run: () => void } };
  const finalNext = (): Next => {
    const a = views.frozen?.score, b = views.live?.score;
    const lk = b?.docs_leaked ?? 0, fk = a?.docs_leaked ?? 0;
    return {
      tone: lk > 0 || fk > 0 ? "bad" : "good", step: 3,
      title: fk > 0 ? `The frozen web leaked ${fk} ${fk === 1 ? "page" : "pages"} captured after the cutoff` : lk > 0 ? `The live web leaked ${lk} ${lk === 1 ? "page" : "pages"} captured after the cutoff` : "No leaks on either web",
      body: `Frozen Brier ${a ? a.brier_agent_all.toFixed(3) : "–"} is the honest score. Live Brier ${b ? b.brier_agent_all.toFixed(3) : "–"} ${lk > 0 ? "looks better only because it read the future." : "matches it."}`,
      act: { label: "Open comparison", run: goCompare },
    };
  };
  const [sharing, setSharing] = useState(false);
  const canShare = !!cur && !busy && cur.run.status === "done" && cur.run.model !== STUB_MODEL_ID;
  async function share() {
    if (!cur) return;
    setSharing(true);
    try {
      const r = await pub.share(cur.run.id);
      const url = `${window.location.origin}/r/${r.share_id}`;
      push("info", `shared ${cur.run.id} as ${r.share_id}`);
      let copied = false;
      try { await navigator.clipboard.writeText(url); copied = true; } catch { /* clipboard blocked */ }
      toast("info", copied ? "Link copied" : "Run shared", url);
    } catch (e) {
      toast("err", "Could not share the run", errText(e));
    } finally { setSharing(false); }
  }
  /** A new set has a new cutoff, so runs of the old set no longer compare. */
  function pickSet(s: string) {
    if (s === SET_ID) return;
    sets.choose(s);
    prevViews.current = { frozen: null, live: null };
    setViews({ frozen: null, live: null });
    push("info", `set ${s}`);
  }
  const resumeCur = () => { if (cur) void runRef.current({ id: cur.run.id, mode: cur.run.mode }); };
  const stopped = !busy && !!cur && !cur.replay && cur.run.status !== "done" && cur.run.status !== "error";
  const next: Next = paused && pay
    ? { tone: "bad", step: fz ? 2 : 1, title: "Run paused: out of credits", body: "The agent stopped before its next search. Pay with the test card in the dialog and the run picks up where it left off." }
    : replay && !busy && !cur?.replay
    ? (REPLAY_IDS[mode]
      ? { tone: "info", step: mode === "frozen" ? 1 : 2, title: `Replay is on: Run loads the recorded ${mode} run`, body: "No credits are spent. Turn Replay off to run the agent live.", act: { label: `Load ${mode} replay`, run: () => void runRef.current() } }
      : { tone: "warn", step: mode === "frozen" ? 1 : 2, title: "Replay is on, but no recorded run is set", body: "Pick a finished run from Run history to view it, or turn Replay off to run the agent.", act: { label: "Turn replay off", run: () => setReplay(false) } })
    : (paused || stopped) && !busy
    ? { tone: "warn", step: tab === "frozen" ? 1 : 2, title: `${tab === "frozen" ? "Frozen" : "Live"} run stopped at ${done} of ${qs.length} questions`, body: balNum <= 0 ? "Out of credits. Resume to pay with the test card, then the run picks up where it left off." : "Resume to answer the rest. Questions already answered are not run again.", act: { label: "Resume run", run: resumeCur } }
    : busy
    ? { tone: "info", step: runM === "frozen" ? 1 : 2, title: `Running on the ${runM} web`, body: runM === tab ? `${done} of ${qs.length || "?"} questions answered. Click any question to watch its searches and pages.` : `You are looking at the ${tab} run. Switch to the ${runM} run to watch it.`, act: runM === tab ? undefined : { label: `Show ${runM} run`, run: () => pickMode(runM) } }
    : balNum <= 0 && cur
    ? { tone: "warn", step: fz ? 2 : 1, title: "No credits left", body: "Top up before the next run. Each search or page read costs 1 credit.", act: { label: "Top up", run: () => void topUp() } }
    : !fz && !lv
    ? { tone: "info", step: 1, title: "Step 1: run the agent on the frozen web", body: "Every search and page is served as of the cutoff date, so the agent can not see the answer.", act: { label: "Run frozen backtest", run: () => runMode("frozen") } }
    : fz && !lv
    ? mismatch && views.frozen
    ? { tone: "info", step: 2, title: `Run the live web with ${modelLabel(views.frozen.run.model)} to compare`, body: `The loaded live run used ${modelLabel(views.live!.run.model)}, so it can not be compared with this frozen run. Pick ${modelLabel(views.frozen.run.model)} as the model, then run the live web.`, act: { label: "Run live backtest", run: () => runMode("live") } }
    : { tone: "info", step: 2, title: "Step 2: run the same agent on the live web", body: "This is the control. It shows how much today's web leaks the answers and flatters the score.", act: { label: "Run live backtest", run: () => runMode("live") } }
    : !fz && lv
    ? { tone: "info", step: 1, title: "Now run the frozen web", body: "You have the live control. Run the frozen web to get the honest score.", act: { label: "Run frozen backtest", run: () => runMode("frozen") } }
    : finalNext();

  return (
    <div className={`app ${active ? "is-live" : ""} ${paused ? "is-paused" : ""}`}>
      <SiteNav here="/" />

      <header className="bar">
        <div className="mark">Groundhog</div>
        <Pick label="Set" value={SET_ID} options={setOptions} onChange={pickSet} disabled={busy} title="Question set. Each set has its own cutoff date." />
        <Pick label="Model" value={MODEL} options={MODELS.map((m) => [m, modelLabel(m)] as [string, string])} onChange={setModel} disabled={busy} title="Model for the next run" />
        <span className="spacer" />
        <div className="seg" role="tablist">
          <button className={mode === "frozen" ? "on" : ""} onClick={() => pickMode("frozen")} title="Every search and page read is served as of the cutoff (f)">Frozen web</button>
          <button className={mode === "live" ? "on" : ""} onClick={() => pickMode("live")} title="Same agent and tools, today's web (l)">Live web</button>
        </div>
        <button className={`btn ${replay ? "on" : ""}`} onClick={() => setReplay((r) => !r)} title="Replay a finished run">Replay</button>
        <button className="search-btn" onClick={() => setCmdk(true)} title="Command palette">
          <svg className="icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
          <span>Search</span><span className="spacer" /><span className="kbd">⌘K</span>
        </button>
        <button className="btn icon-only" onClick={() => setKeysOpen(true)} title="Keyboard shortcuts">?</button>
        <div className={`credits ${rate > 0 ? "burning" : ""} ${balNum <= 0 ? "zero" : balNum < 20 ? "low" : ""}`} title="Prepaid CREEM credits. 1 credit = 1 search or 1 page read.">
          <CreditMeter value={balNum} full={creditFull} />
          <button className="cr-add" onClick={topUp} disabled={!cur}>Top up</button>
        </div>
        <button className={`go ${busy ? "busy" : ""}`} onClick={() => void run()} disabled={busy} title="Run (r)">
          {busy ? <><Glyph kind="running" />Running</> : <><svg className="icon" viewBox="0 0 24 24"><polygon points="6 3 20 12 6 21 6 3" /></svg>Run backtest</>}
        </button>
      </header>

      <main className="page">
        {introOpen && (
          <div className="intro">
            <div className="intro-t">
              <b>Backtest an AI agent on the web as it was on <span className="intro-date">{setLabel(asOf)}</span>.</b>
              <span>Questions resolved after that date, so the agent can not look up the answer. A live-web run of the same agent is the control.</span>
              <a className="lnk intro-ex" href={`/leaks?set=${SET_ID}`}>See a finished frozen and live pair</a>
            </div>
            <button className="btn sm" onClick={() => { setIntroOpen(false); try { localStorage.setItem("groundhog.intro", "off"); } catch { /* ignore */ } }} aria-label="Dismiss">Dismiss</button>
          </div>
        )}
        {labels.length > 0 && <div className="flags">{labels.map(([t, k, tip]) => <span key={t} className={`tag ${k}`} title={tip}><Glyph kind={(k === "bad" ? "leak" : k === "warn" ? "warn" : "info") as GlyphKind} />{t}</span>)}</div>}
        {error && <div className="err" onClick={() => setError(null)} title="Click to dismiss">{error}</div>}
        <div className={`next ${next.tone}`}>
          <ol className="steps">
            {["Frozen run", "Live run", "Compare"].map((t, i) => (
              <li key={t} className={`${(i === 0 && fz) || (i === 1 && lv) || (i === 2 && fz && lv) ? "done" : ""} ${i + 1 === next.step ? "on" : ""}`}><span className="st-n">0{i + 1}</span>{t}</li>
            ))}
          </ol>
          <div className="next-t"><b>{next.title}</b><span>{next.body}</span></div>
          {next.act && <button className="go" onClick={next.act.run} disabled={busy}>{next.act.label}</button>}
        </div>
        <div className="hero-cards">
          <div className="card hero-wall"><Wall qs={qs} mode={tab} asOf={asOf} /></div>
          <div className="card run-card">
            <div className="run-h">
              <p className="card-t">{tab === "frozen" ? "Frozen run" : "Live run"} {cur && <span className="num dim">{cur.run.id}</span>} {cur && <span className="dim run-model">{modelLabel(cur.run.model)}</span>}</p>
              {canShare && <button className="btn sm share" onClick={() => void share()} disabled={sharing} title="Make this run public and copy its link">{sharing ? "Sharing…" : "Share"}</button>}
              <span className={`stat ${paused ? "warn" : runStatus === "running" ? "accent" : runStatus === "done" ? "good" : "dim"}`}>
                <Glyph kind={paused ? "paused_payment" : runStatus === "running" ? "running" : runStatus === "done" ? "done" : "queued"} />
                {paused ? "Paused for payment" : runStatus === "running" ? "Running" : runStatus === "done" ? "Finished" : "No run yet"}
              </span>
            </div>
            <div className="run-sub"><span>{cur ? <><Num value={done} /> of {qs.length} {qs.length === 1 ? "question" : "questions"}</> : <>Press <span className="kbd">r</span> to run</>}</span><span className="num">{elapsedText}</span></div>
            <div className="barcode">
              {(qs.length ? qs : Array.from({ length: 12 }, () => null)).map((q, i) => (
                <span key={i} className={`${q?.status ?? ""} ${q && selId === q.question_id ? "focus" : ""}`} title={q ? `${q.question_id}: ${q.status.replace("_", " ")}` : ""}
                  onClick={() => q && setFocusQ(q.question_id)} />
              ))}
            </div>
            <div className="metrics">
              {metrics.slice(1).map((m) => (
                <div key={m.k} className={`metric ${m.cls ?? ""}`} title={m.tip}>
                  <span className="m-k">{m.k}</span>
                  <span className="m-v num">{m.v}</span>
                  {m.s && <span className="m-s">{m.s}</span>}
                </div>
              ))}
            </div>
            {views[other] && <button className="link" onClick={() => pickMode(other)}>Show {otherName.toLowerCase()}</button>}
          </div>
        </div>

        <div className="work">
          <div className="card">
            <div className="card-bar">
              <p className="card-t">Questions</p>
              <span className="spacer" />
              <label className="search">
                <svg className="icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
                <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter by text, id or host" />
                <span className="kbd">/</span>
              </label>
              <button className="btn" onClick={exportCsv} disabled={!cur} title="Export (e)">Export CSV</button>
            </div>
            <QuestionTable qs={qs} focus={selId} onFocus={setFocusQ} query={query} />
          </div>
          <aside className="card rail">
            <Inspector q={sel} idx={selIdx} total={qs.length} other={selOther} otherLabel={otherName} span={sel ? spans[tab][sel.question_id] : undefined} now={now} onStep={step} />
          </aside>
        </div>

        <div className="cols">
          <div className="col">
          <div className="card" id="compare">
            <div className="card-h"><p className="card-t">Frozen against live</p><p className="card-d">Same questions, same agent. Where the live web moved the forecast.</p></div>
            <div className="card-c">{mismatch ? <div className="empty">The frozen and live runs loaded here use different models or sets, so they are not compared. Run the live web with the model of the frozen run.</div> : <Compare frozen={gate(views.frozen)} live={gate(views.live)} focus={selId} onPick={(id) => { setFocusQ(id); document.querySelector(`tr[data-q="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }} />}</div>
          </div>
          <div className="card stage">
            <div className="card-h"><p className="card-t">Run trace</p><p className="card-d">One lane per question. Ticks are searches.</p></div>
            <div className="card-c"><Timeline qs={qs} spans={spans[tab]} start={started[tab]} now={ended[tab] ?? now} marks={marks} /></div>
          </div>
          </div>
          <div className="col">
          <div className="card">
            <div className="card-h"><p className="card-t">Score</p><p className="card-d">Brier score, lower is better. 0.25 is a coin flip.</p></div>
            <div className="card-c">{views.frozen || views.live ? <ScorePanel frozen={mismatch ? (tab === "frozen" ? views.frozen : null) : views.frozen} live={mismatch ? (tab === "live" ? views.live : null) : views.live} /> : <div className="empty">Scores appear when a run finishes.</div>}</div>
          </div>
          <div className="card">
            <div className="card-h"><p className="card-t">Forecasts against the market</p><p className="card-d">{tab === "frozen" ? "Frozen" : "Live"} run, probability of YES.</p></div>
            <div className="card-c">{qs.length ? <ForecastChart qs={qs} other={qsOther} mode={tab} /> : <div className="empty">Forecasts appear as each question is answered.</div>}</div>
          </div>
          <div className="card">
            <div className="card-h"><p className="card-t">Credits</p><p className="card-d">Prepaid CREEM credits. 1 credit per search or page read.</p></div>
            <div className="card-c"><CreditMeter value={balNum} full={creditFull} size="lg" /><CreditLedger rows={rows} /></div>
          </div>
          <div className="card">
            <div className="card-h"><p className="card-t">Run history</p><p className="card-d">Runs started or loaded in this browser. Click one to load it.</p></div>
            <div className="card-c"><RunHistory list={history} current={[views.frozen?.run.id, views.live?.run.id].filter((x): x is string => !!x)} onLoad={(e) => void loadRun(e)} onClear={() => setHistory([])} /></div>
          </div>
          </div>
        </div>
      </main>

      <footer className={`ticker ${logOpen ? "open" : ""}`}>
        <button className="ticker-line" onClick={() => setLogOpen((o) => !o)}>
          <span className="live-dot" data-on={busy} />
          {last ? <><span className={`lv ${last.lv}`}>{last.lv}</span><span className="msg">{last.msg}</span></> : <span className="msg dim">Waiting for a run</span>}
          <span className="spacer" />
          <span className="dim">{logOpen ? "Hide log" : `Log, ${log.length} events`}</span>
          <span className="kbd">g</span>
        </button>
        {logOpen && <EventLog lines={log} />}
      </footer>

      <CommandPalette open={cmdk} onClose={() => setCmdk(false)} commands={commands} />
      <Shortcuts open={keysOpen} onClose={() => setKeysOpen(false)} />
      <Toasts items={toasts} onDismiss={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />

      {pay && pay.info.packs.length > 0 && (
        <PaymentDialog
          info={pay.info}
          waiting={pay.url}
          onPick={pickPack}
          onClose={() => { cancelled.current = true; setPay(null); }}
        />
      )}
    </div>
  );
}
