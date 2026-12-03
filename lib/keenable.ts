import type { ServedDocument } from "./types";

/** Only module that calls Keenable (section 13). */
export async function search(_runId: string, _query: string, _maxResults: number): Promise<unknown> {
  throw new Error("not implemented");
}

export async function fetchDocs(_runId: string, _urls: string[]): Promise<ServedDocument[]> {
  throw new Error("not implemented");
}
