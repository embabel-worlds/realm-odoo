/*
 * How a method reads: one statement over this realm's own types, through `this.gateway.realm.query`,
 * and nothing returned from a read that did not complete.
 *
 * A producer that failed or answered for only some of its keys still lets the engine return rows,
 * with a warning saying so. A method that summed those rows would state a confident figure about
 * records it never saw, so a warning of that kind is thrown, naming the failure, instead.
 */

export type Row = Record<string, unknown>;

interface QueryResult {
  rows?: Row[];
  warnings?: unknown[];
}

interface RealmGateway {
  realm: { query(args: { cypher: string; params?: Record<string, unknown> }): Promise<QueryResult> };
  views: Record<string, (args: Record<string, unknown>) => Promise<QueryResult>>;
}

/* The engine's words for an answer that is missing records, as opposed to advice about a query. */
const INCOMPLETE =
  /^(PRODUCER_ERROR|PARTIAL_RESULT|INCOMPLETE_\w+|TOO_EXPENSIVE|MATERIALIZATION_FAILED|FILTER_STARVED|NEEDS_FILTER|LOOKUP_FAULT|UNMET_DEMAND|UNAVAILABLE|SOURCE_UNREADABLE|SOURCE_UNANSWERED|FAILED):/;

/** Every statement a method sends ends in this, the most rows a realm's own read may return. */
export const CAP = 512;

function complete(result: QueryResult, what: string): Row[] {
  const problems = (result?.warnings ?? []).map(String).filter((w) => INCOMPLETE.test(w));
  if (problems.length > 0) throw new Error(`${what} could not be read in full, so no answer is given: ${problems.join(" | ")}`);
  return result?.rows ?? [];
}

/** The rows of one read of this realm's own types; `what` names it in the error a failed read raises. */
export async function read(gateway: unknown, what: string, cypher: string, params: Record<string, unknown>): Promise<Row[]> {
  return complete(await (gateway as RealmGateway).realm.query({ cypher, params }), what);
}

/** Refuses an answer that may have been cut at the cap, rather than present the first 512 as all. */
export function uncapped(rows: Row[], what: string): Row[] {
  if (rows.length >= CAP) throw new Error(`${what} has more than ${CAP - 1} records, more than one method call answers; ask a narrower question with a query`);
  return rows;
}

export const text = (v: unknown): string | null => (v === null || v === undefined || v === false || String(v).trim() === "" ? null : String(v).trim());
export const num = (v: unknown): number | null => (v === null || v === undefined || v === false || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const money = (v: number): number => Math.round(v * 100) / 100;

/** The asOf argument as YYYY-MM-DD, or today's UTC day. */
export function asOfDay(asOf: unknown): string {
  if (asOf === undefined || asOf === null || asOf === "") return new Date().toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(asOf));
  if (!match) throw new Error(`asOf must be a day, YYYY-MM-DD, not ${JSON.stringify(asOf)}`);
  return match[1];
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}
