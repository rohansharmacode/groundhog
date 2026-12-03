"use client";
import { useEffect, useMemo, useRef, useState } from "react";

export interface Command { id: string; label: string; hint?: string; group: string; run: () => void; disabled?: boolean }

/** Cmd/Ctrl+K palette. Arrow keys move, Enter runs, Esc closes. */
export function CommandPalette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return commands.filter((c) => !c.disabled && (!s || `${c.group} ${c.label} ${c.hint ?? ""}`.toLowerCase().includes(s)));
  }, [q, commands]);

  useEffect(() => { if (open) { setQ(""); setI(0); setTimeout(() => input.current?.focus(), 10); } }, [open]);
  useEffect(() => setI(0), [q]);
  if (!open) return null;

  function key(e: React.KeyboardEvent) {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(list.length - 1, x + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
    else if (e.key === "Enter" && list[i]) { list[i]!.run(); onClose(); }
  }

  let lastGroup = "";
  return (
    <div className="overlay cmdk-overlay" onMouseDown={onClose}>
      <div className="cmdk" onMouseDown={(e) => e.stopPropagation()} onKeyDown={key}>
        <div className="cmdk-in">
          <span className="cmdk-icon">›</span>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a command or a question id" />
          <span className="kbd">esc</span>
        </div>
        <div className="cmdk-list">
          {list.length === 0 && <div className="cmdk-empty">No matching command.</div>}
          {list.map((c, k) => {
            const head = c.group !== lastGroup ? (lastGroup = c.group) : null;
            return (
              <div key={c.id}>
                {head && <div className="cmdk-group">{head}</div>}
                <div className={`cmdk-item ${k === i ? "on" : ""}`} onMouseEnter={() => setI(k)} onClick={() => { c.run(); onClose(); }}>
                  <span>{c.label}</span>
                  {c.hint && <span className="cmdk-hint">{c.hint}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="cmdk-foot"><span><span className="kbd">↑</span><span className="kbd">↓</span> move</span><span><span className="kbd">↵</span> run</span></div>
      </div>
    </div>
  );
}
