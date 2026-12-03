/** Section 3 item 1: the server takes as_of from the run. A caller-supplied as_of is a 400. */
export function rejectCallerAsOf(body: unknown): Response | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  if ("as_of" in (body as Record<string, unknown>)) {
    return Response.json({ error: "as_of_not_allowed", message: "as_of comes from the run" }, { status: 400 });
  }
  return null;
}

/** Section 3 item 4: a rationale has fewer than 60 words. */
export function capRationale(text: string, maxWords = 59): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, maxWords).join(" ");
}
