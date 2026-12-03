"use client";
import type React from "react";
import { MOCK } from "../lib/api";

const LINKS: [string, string][] = [
  ["/", "Console"],
  ["/leaderboard", "Leaderboard"],
  ["/leaks", "Leaks"],
  ["/analytics", "Calibration"],
  ["/rolling", "Rolling"],
  ["/docs", "API"],
];

/** One thin ruled strip across every page. The current page is the one in full white. */
export function SiteNav({ here }: { here: string }) {
  return (
    <nav className="site-nav" aria-label="Pages">
      {LINKS.map(([href, t]) => (
        <a key={href} href={href} className={href === here ? "on" : ""} aria-current={href === here ? "page" : undefined}>{t}</a>
      ))}
      <span className="spacer" />
      {MOCK && here !== "/" && <span className="tag warn" title="NEXT_PUBLIC_MOCK=1: every number on these pages is sample data">Mock data</span>}
    </nav>
  );
}

/** Plain select with a mono label, used for the set and model pickers. */
export function Pick<T extends string>({ label, value, options, onChange, disabled, title }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean; title?: string;
}) {
  return (
    <label className="pick" title={title}>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} disabled={disabled}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );
}

/** Page head for the subpages: title, one line of plain text, and controls on the right. */
export function PageHead({ title, sub, children }: { title: string; sub: string; children?: React.ReactNode }) {
  return (
    <header className="ph">
      <div className="ph-t">
        <a href="/" className="mark">Groundhog</a>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      {children && <div className="ph-c">{children}</div>}
    </header>
  );
}
