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
                <div key={p.id} className="pack">
                  <span><div className="c">{p.credits.toLocaleString()} credits</div><div className="u">${perCredit(p.price_usd, p.credits)} per credit</div></span>
                  {info.packs.length > 1 && <button className="go sm" onClick={() => onPick(p.id)}>Pay ${p.price_usd} (test card)</button>}
                  {info.packs.length === 1 && <span className="p">${p.price_usd}</span>}
                </div>
              ))}
              <p className="pay-note">CREEM test mode. Use the test card, no real money moves.</p>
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
        <div className="dialog-f">
          <button className="btn ghost" onClick={onClose}>Cancel run</button>
          {!waiting && info.packs.length === 1 && (
            <button className="go" onClick={() => onPick(info.packs[0]!.id)}>Pay ${info.packs[0]!.price_usd} (test card)</button>
          )}
        </div>
      </div>
    </div>
  );
}
