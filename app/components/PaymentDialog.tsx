"use client";
import { QRCodeSVG } from "qrcode.react";
import type { PaymentRequired } from "../../lib/types";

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
        <h2>Out of credits</h2>
        <p>Balance {info.balance}. This call needs {info.required}.</p>
        {!waiting ? (
          <div className="packs">
            {info.packs.map((p) => (
              <button key={p.id} onClick={() => onPick(p.id)}>
                {p.credits} credits for ${p.price_usd}
              </button>
            ))}
          </div>
        ) : (
          <div className="pay">
            {waiting.startsWith("https://") ? (
              <>
                <QRCodeSVG value={waiting} size={200} />
                <p>
                  <a href={waiting} target="_blank" rel="noreferrer">Open checkout</a>
                </p>
              </>
            ) : (
              <p className="muted">Checkout link is not valid.</p>
            )}
            <p className="waiting">Waiting for payment. The run resumes by itself.</p>
          </div>
        )}
        <button className="ghost" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}
