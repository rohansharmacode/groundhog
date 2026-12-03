/** Only module that calls CREEM (section 13). */
export async function createCheckout(_packId: string, _runId: string): Promise<{ checkout_url: string }> {
  throw new Error("not implemented");
}

export function verifyWebhook(_rawBody: string, _signature: string): boolean {
  throw new Error("not implemented");
}
