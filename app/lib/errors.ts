import type { PaymentRequired } from "../../lib/types";

/** Thrown by the API client on HTTP 402. */
export class PaymentRequiredError extends Error {
  constructor(public body: PaymentRequired) {
    super("payment_required");
  }
}
