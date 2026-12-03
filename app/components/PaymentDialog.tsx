"use client";
import { QRCodeSVG } from "qrcode.react";
import type { PaymentRequired } from "../../lib/types";
import { perCredit } from "../lib/format";

/** Shown on HTTP 402. The run resumes by itself once the CREEM webhook grants credits. */
export function PaymentDialog({
  info,
  waiting,
  onPick,
  onClose,
}: {
  info: PaymentRequired;
  /** Checkout URL once a pack is chosen. Null before. */
  waiting: string | null;
  onPick: (packId: string) => void;
  onClose: () => void;
}) {
  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="dialog">
        <div className="panel-h">
          <h2>Run paused · out of credits</h2>
          <span className="code">HTTP 402</span>
        </div>
        <div className="panel-b">
          <div className="kv">
            <span>Balance</span><span>{info.balance}</span>
            <span>Required for next call</span><span>{info.required}</span>
            <span>Code</span><span>{info.code}</span>
          </div>
          {!waiting ? (
            <div className="packs">
              {info.packs.map((p) => (
                <button key={p.id} className="pack" onClick={() => onPick(p.id)}>
                  <span><div className="c">{p.credits.toLocaleString()} credits</div><div className="u">{p.id}</div></span>
                  <span style={{ textAlign: "right" }}>
                    <div className="p">${p.price_usd}</div>
                    <div className="u">${perCredit(p.price_usd, p.credits)} / credit</div>
                  </span>
                </button>
              ))}
            </div>
          ) : waiting.startsWith("https://") ? (
            <div className="qr">
              <div className="box"><QRCodeSVG value={waiting} size={132} bgColor="#ffffff" fgColor="#0a0b0d" /></div>
              <div>
                <div style={{ color: "var(--text-2)", fontSize: 13, marginBottom: 8 }}>Scan, or open the CREEM test checkout.</div>
                <a className="btn" href={waiting} target="_blank" rel="noreferrer">Open checkout ↗</a>
              </div>
            </div>
          ) : (
            <p style={{ color: "var(--text-3)" }}>Checkout link is not valid.</p>
          )}
          {waiting && <div className="waiting"><span className="spin" />Waiting for webhook. The run resumes by itself.</div>}
        </div>
        <div className="dialog-f"><button className="btn ghost" onClick={onClose}>Cancel run</button></div>
      </div>
    </div>
  );
}
