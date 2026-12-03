"use client";
import { useEffect, useState } from "react";
import { errText, pub, setLabel, type SetInfo } from "./public";

const KEY = "groundhog.set";
export const DEFAULT_SET = process.env.NEXT_PUBLIC_SET_ID ?? "2026-09-01-mixed";

/** Question sets from GET /v1/sets, and the picked one. The pick lives in ?set= and in localStorage, so every page opens on the same set. */
export function useSets() {
  const [sets, setSets] = useState<SetInfo[]>([]);
  const [set, setSet] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    pub.sets().then((s) => {
      if (!alive) return;
      setSets(s);
      const fromUrl = new URL(window.location.href).searchParams.get("set");
      const saved = localStorage.getItem(KEY);
      const pick = [fromUrl, saved, DEFAULT_SET].find((x) => x && s.some((y) => y.set_id === x)) ?? s[s.length - 1]?.set_id ?? DEFAULT_SET;
      setSet(pick);
    }).catch((e) => { if (alive) { setErr(errText(e)); setSet(DEFAULT_SET); } });
    return () => { alive = false; };
  }, []);

  const choose = (s: string) => {
    setSet(s);
    try { localStorage.setItem(KEY, s); } catch { /* private mode */ }
    const u = new URL(window.location.href);
    u.searchParams.set("set", s);
    window.history.replaceState(null, "", u.pathname + u.search + u.hash);
  };

  const options: [string, string][] = (sets.length ? sets : set ? [{ set_id: set, as_of: "", count: 0 }] : []).map((s) => [s.set_id, `${setLabel(s)}${s.count ? ` · ${s.count} q` : ""}`]);
  return { sets, set, choose, options, err };
}
