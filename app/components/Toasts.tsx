"use client";
export interface Toast { id: number; lv: "info" | "warn" | "err"; title: string; body?: string }

export function Toasts({ items, onDismiss }: { items: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.lv}`} onClick={() => onDismiss(t.id)}>
          <span className={`toast-bar ${t.lv}`} />
          <div><div className="toast-t">{t.title}</div>{t.body && <div className="toast-b">{t.body}</div>}</div>
        </div>
      ))}
    </div>
  );
}
