/** Small custom status glyphs, drawn on a 12 px grid. They replace round dots and pill bubbles. */
export type GlyphKind = "queued" | "running" | "paused_payment" | "done" | "error" | "warn" | "info" | "leak" | "lock";

export function Glyph({ kind, title }: { kind: GlyphKind; title?: string }) {
  return (
    <svg className={`glyph g-${kind}`} viewBox="0 0 12 12" width="12" height="12" aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
      {title && <title>{title}</title>}
      {kind === "queued" && <rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1.5" />}
      {kind === "running" && <>
        <rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1" />
        <path className="g-spin" d="M2.5 2.5h7v7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      </>}
      {kind === "paused_payment" && <><rect x="3" y="2.5" width="2" height="7" fill="currentColor" /><rect x="7" y="2.5" width="2" height="7" fill="currentColor" /></>}
      {kind === "done" && <><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" /><path d="M3.6 6.2 5.3 7.9 8.6 4.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" /></>}
      {kind === "error" && <path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />}
      {kind === "warn" && <><path d="M6 1.6 10.8 10H1.2z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="miter" /><path d="M6 4.8v2.6M6 8.4v.9" stroke="currentColor" strokeWidth="1.2" /></>}
      {kind === "info" && <><path d="M6 1.5 10.5 6 6 10.5 1.5 6z" fill="none" stroke="currentColor" strokeWidth="1.1" /><path d="M6 4.6v.6M6 6v2" stroke="currentColor" strokeWidth="1.2" /></>}
      {kind === "leak" && <><path d="M6 1v10" stroke="currentColor" strokeOpacity="0.5" strokeWidth="1" /><path d="M1.5 6h8M7.2 3.6 9.6 6 7.2 8.4" fill="none" stroke="currentColor" strokeWidth="1.4" /></>}
      {kind === "lock" && <><rect x="2.5" y="5.5" width="7" height="5" fill="none" stroke="currentColor" strokeWidth="1.1" /><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.1" /></>}
    </svg>
  );
}
