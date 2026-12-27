/*
 * How a method reads: one statement over this realm's own types, through `this.gateway.realm.query`,
 * and nothing returned from a read that did not complete.
 *
 * A producer that failed or answered for only some of its keys still lets the engine return rows,
 * with a warning saying so. A method that summed those rows would state a confident figure about
 * records it never saw, so any warning that is not known to be plain advice is thrown instead.
 */

export type Row = Record<string, unknown>;

interface QueryResult {
  rows?: Row[];
  warnings?: unknown[];
}

interface RealmGateway {
  realm: { query(args: { cypher: string; params?: Record<string, unknown> }): Promise<QueryResult> };
}

/*
 * The warnings an answer may stand beside: what a read cost, which edges it walked, a rule nobody could check, and
 * the reminder not to add two currencies, which no method does. In each the rows are whole. Every other warning
 * refuses the answer, one the engine starts giving after this was written included.
 */
const ADVICE = /^(?:(?:FILTERED_IN_GRAPH|EMPTY_NOT_KEPT|AGGREGATE_NOT_PUSHED|PUSHDOWN_VALUE_UNMATCHED|AUDIT_TRAIL|RULE_UNCHECKED):|These rows span \d+ different `currency` values )/;

/** Every statement a method sends ends in this, the most rows a realm's own read may return. */
export const CAP = 512;

/** A partner by id, through the door that reaches every partner, companies and people alike. */
export const PARTNER = "MATCH (book:OdooBook {scope:'all'})-[:HAS_PARTNER]->(c:OdooCustomer) WHERE c.id = $id";
/** A deal by id, through the door that reaches every deal, open, won and lost (archived). */
export const DEAL = "MATCH (book:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.id = $id";

/* Said when a step had no record to start from. Beside no rows it is the answer. A 404 from Odoo is NOT_FOUND
   too, without `(anchor)`, and is never "none": it means Odoo has no such model, so nothing was read. */
const NOTHING_TO_LOOK_UP = /^PARTIAL_RESULT: NOT_FOUND — producer '[^']*' \(anchor\):/;

function complete(result: QueryResult, what: string): Row[] {
  if (!Array.isArray(result?.rows)) throw new Error(`${what} could not be read, so no answer is given`);
  const none = result.rows.length === 0;
  const problems = (result.warnings ?? []).map(String).filter((w) => !ADVICE.test(w) && !(none && NOTHING_TO_LOOK_UP.test(w)));
  if (problems.length > 0) throw new Error(`${what} could not be read in full, so no answer is given: ${problems.join(" | ")}`);
  return result.rows;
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
/** A yes or no. One that was not read is refused: it is not a no. */
export function flag(v: unknown, what: string): boolean {
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  throw new Error(`${what} was not read, so no answer is given`);
}
/* Clears what adding floats leaves behind (0.1 + 0.2). Six places, not two: Odoo sends an amount in its
   currency's own units and places, and some have three (KWD) or none (JPY). */
export const money = (v: number): number => Math.round(v * 1e6) / 1e6;

/** The day of a date Odoo always sets. One that was not read, or is no date, is refused: nothing is late by it. */
export function day(v: unknown, what: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(text(v) ?? "");
  if (!match || Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`))) throw new Error(`no ${what} was read, so what is late is not known`);
  return match[1];
}

/** The currency of an amount. One that was not read is refused: the amount would be money of no currency. */
export function currencyOf(v: unknown, what: string): string {
  const c = text(v);
  if (c === null) throw new Error(`no currency was read for ${what}, so no figure is given`);
  return c;
}

/** An amount a figure is built on. One that was not read is refused: it is not zero. */
export function amount(v: unknown, what: string): number {
  const n = num(v);
  if (n === null) throw new Error(`no ${what} was read, so no figure is given`);
  return n;
}

/** The asOf argument as YYYY-MM-DD, or today's UTC day. */
export function asOfDay(asOf: unknown): string {
  if (asOf === undefined || asOf === null || asOf === "") return new Date().toISOString().slice(0, 10);
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(asOf));
  const time = match ? Date.parse(`${match[1]}T00:00:00Z`) : NaN;
  /* A day no calendar has (June 31) is refused: it would parse as another day, or as none, and nothing is overdue by then. */
  if (!match || Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== match[1]) throw new Error(`asOf must be a day, YYYY-MM-DD, not ${JSON.stringify(asOf)}`);
  return match[1];
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}
