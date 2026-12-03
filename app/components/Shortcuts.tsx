"use client";

export const KEYS: [string, string][] = [
  ["r", "Run a backtest"],
  ["f / l", "Frozen web / live web"],
  ["j / k", "Next / previous question"],
  ["/", "Filter questions"],
  ["c", "Go to compare"],
  ["e", "Export questions as CSV"],
  ["g", "Toggle event log"],
  ["Esc", "Clear selection, close"],
  ["⌘K", "Command palette"],
  ["?", "This list"],
];

export function Shortcuts({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog keys" onClick={(e) => e.stopPropagation()}>
        <div className="panel-h"><h2>Keyboard</h2></div>
        <div className="panel-b">
          {KEYS.map(([k, v]) => <div key={k} className="key-row"><span className="kbd">{k}</span><span>{v}</span></div>)}
        </div>
      </div>
    </div>
  );
}
