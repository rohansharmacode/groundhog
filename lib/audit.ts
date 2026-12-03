import type { ServedDocument } from "./types";

/** Leak audit: drop documents with acquired_at after as_of and count them (section 12). */
export function auditDocuments(_asOf: string, _docs: ServedDocument[]): { kept: ServedDocument[]; dropped: number } {
  throw new Error("not implemented");
}
