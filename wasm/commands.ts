/*
 * What can be done to an Odoo customer or deal. The types in handlers.ts extend these classes. Each
 * command calls one operation of apis/odoo-writes.json, of the API `odoorecords` for a note or a follow-up or
 * `odooasked` for a call or a change to a deal. realm.ts declares both. An operation's fields go under `body`.
 *
 * `bookCall` and `update` ask the owner every time, because their operations say `approval: always`. The
 * host then answers the call at once with the request it made, not with Odoo's answer, so what a command
 * returns says which of the two it is. The owner decides from the request alone, and an id says little,
 * so these two put in `context`, where Odoo ignores what it doesn't know, what they read of the record.
 * Nothing but these methods can call `odooasked`, so nobody else can write those words.
 */
import { Entity, Reads } from "@embabel/realm-types";
import { CAP, DEAL, PARTNER, num, read, text } from "./read.ts";
import type { Row } from "./read.ts";

/** What became of a command. */
export interface Outcome {
  /** Whether Odoo has it: false while it waits for the owner and after a no, and when that is `unknown`. */
  sent: boolean;
  /**
   * `sent` when it went out now. Otherwise where the owner's answer stands: `pending`, `approved` (it was
   * sent when they approved it, and not again now), `rejected`, or `unknown` (sent, and no
   * answer came back, so look in Odoo). `unchanged`: the deal held these values already, so nobody was asked.
   */
  status: string;
  /** The request in Approvals, when the owner was asked. */
  request: string | null;
  /** Where the request stands, in the host's words, or why nothing was sent. */
  note: string | null;
}

/** What became of a note, a follow-up or a meeting. */
export interface CreatedOutcome extends Outcome {
  /** Odoo's id of it once it was sent, or null when it wasn't or its id is not known. */
  id: number | null;
}

/** What became of a change to a deal. */
export interface UpdateOutcome extends Outcome {
  /** What the fields held when the call was made. */
  was: string;
}

export interface FollowUp {
  /** What needs doing, as it will read in Odoo. */
  summary: string;
  /** The due day, `YYYY-MM-DD`. */
  due: string;
  /** More detail, shown with the activity. */
  note?: string;
  /** A to-do, or a call to make. Defaults to a to-do. */
  kind?: "todo" | "call";
}

export interface CallBooking {
  /** What the meeting is called in the calendar. */
  title: string;
  /** When it starts, as an ISO date-time: `2027-01-20T15:00:00+10:00`. Read as UTC when it carries no offset. */
  start: string;
  /** How long it lasts. Defaults to 30 minutes. */
  minutes?: number;
  /** Agenda or context, shown on the event. */
  description?: string;
  /**
   * Whether Odoo emails the customer an invitation. Defaults to false: an invitation cannot be
   * recalled, so sending one is something a caller asks for, never something that happens to it.
   */
  sendInvitation?: boolean;
}

/** The fields of a deal that can be changed, by Odoo's own names. */
export interface DealChange {
  /** The deal's title. */
  name?: string;
  /** The pipeline stage, by id. */
  stage_id?: number;
  /** In the company's currency. */
  expected_revenue?: number;
  /** Odoo's percent, 0 to 100: 65, not 0.65. A deal's own `probability` is the fraction. */
  probability?: number;
  /** The expected closing day, `YYYY-MM-DD`. */
  date_deadline?: string;
  /** The salesperson's Odoo user id. */
  user_id?: number;
  /** Odoo's stars: 0 low, 1 medium, 2 high, 3 very high. */
  priority?: "0" | "1" | "2" | "3";
}

interface Neighbor {
  id: string;
  label: string;
  name?: string;
  hops: number;
  relPath?: string[];
}

type Answer = Record<string, unknown> | unknown[] | boolean | null;
/* The gateway these commands call; `this.gateway` is untyped in a realm's own classes. */
type Operations = Record<string, (args: { body: object }) => Promise<Answer>>;
const odoo = (gateway: unknown) => (gateway as { odoorecords: Operations }).odoorecords;
const asked = (gateway: unknown) => (gateway as { odooasked: Operations }).odooasked;
const kg = (gateway: unknown) => (gateway as { kg: { neighbors(args: unknown): Promise<Neighbor[]> } }).kg;

const textOf = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Odoo's answer, or the host's when the call is held for the owner, which it marks `held: true`. */
function heldBy(answer: Answer): Record<string, unknown> | null {
  return answer !== null && typeof answer === "object" && !Array.isArray(answer) && answer.held === true ? answer : null;
}

function outcome(answer: Answer): Outcome {
  const held = heldBy(answer);
  if (held === null) return { sent: true, status: "sent", request: null, note: null };
  const status = textOf(held.status) ?? "unknown";
  return { sent: status === "approved", status, request: textOf(held.request), note: textOf(held.note) };
}

/** With the id Odoo gave: its answer is a list of the one id, which an approved request keeps as text. */
function created(answer: Answer): CreatedOutcome {
  const held = heldBy(answer);
  const id = held ? /^\s*\[?\s*(\d+)\s*\]?\s*$/.exec(textOf(held.result) ?? "")?.[1] : Array.isArray(answer) ? answer[0] : null;
  return { ...outcome(answer), id: num(id) };
}

function someText(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} needs some text`);
  return v;
}

/** A day some calendar has, as Odoo takes it. */
function dayOf(v: unknown, what: string): string {
  const day = String(v);
  const time = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day) throw new Error(`${what} must be a day, YYYY-MM-DD, got '${day}'`);
  return day;
}

function activityBody(id: number, f: FollowUp & { assigneeUserId?: unknown }) {
  /* It did take one, and a caller who still gives it would believe that somebody was told. */
  if (f?.assigneeUserId != null) throw new Error("a follow-up cannot be assigned here, only in Odoo by a person, so nothing was scheduled");
  return {
    ids: [id],
    summary: someText(f?.summary, "a follow-up's summary"),
    date_deadline: dayOf(f.due, "due"),
    ...(f.note ? { note: f.note } : {}),
    act_type_xmlid: f.kind === "call" ? "mail.mail_activity_data_call" : "mail.mail_activity_data_todo",
  };
}

/* The deal as update compares it: each field by Odoo's name, with the names of its customer, stage and salesperson. */
const DEAL_NOW = `${DEAL} OPTIONAL MATCH (l:OdooLead)-[:LEAD_OF]->(c:OdooCustomer) RETURN l.partner_id AS customer_id, c.name AS customer, l.status AS status,
  l.title AS name, l.stage_id AS stage_id, l.stage AS stage, l.expected_revenue AS expected_revenue, l.currency AS currency,
  l.probabilityPercent AS probability, l.date_deadline AS date_deadline, l.user_id AS user_id, l.ownerName AS owner, l.priority AS priority LIMIT ${CAP}`;

/* What each field a deal can be changed in takes, and how the owner is told what it holds, before the change and after. */
const CHANGES: Record<keyof DealChange, { takes: string; ok: (v: unknown) => boolean; held: (now: Row) => string }> = {
  name: { takes: "some text", ok: (v) => typeof v === "string" && v.trim() !== "", held: (now) => `name ${JSON.stringify(text(now.name))}` },
  stage_id: { takes: "a stage's id", ok: isId, held: (now) => `stage ${named(now.stage, now.stage_id)}${now.wins ? ", which means won" : ""}` },
  expected_revenue: { takes: "a number", ok: (v) => typeof v === "number" && Number.isFinite(v), held: (now) => `expected revenue ${num(now.expected_revenue) ?? "none"} ${text(now.currency) ?? ""}`.trim() },
  probability: { takes: "Odoo's percent, 0 to 100 (65, not 0.65)", ok: (v) => typeof v === "number" && (v === 0 || (v >= 1 && v <= 100)), held: (now) => `probability ${num(now.probability) ?? "none"}` },
  date_deadline: { takes: "a day, YYYY-MM-DD", ok: (v) => dayOf(v, "date_deadline") !== "", held: (now) => `closing on ${text(now.date_deadline) ?? "no day"}` },
  user_id: { takes: "a user's id", ok: isId, held: (now) => `salesperson ${named(now.owner, now.user_id)}` },
  priority: { takes: '"0", "1", "2" or "3"', ok: (v) => typeof v === "string" && /^[0-3]$/.test(v), held: (now) => `priority ${text(now.priority) ?? "none"}` },
};

function isId(v: unknown): boolean {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

function named(name: unknown, id: unknown): string {
  return text(id) === null ? "none" : `${text(name) ?? ""} (${text(id)})`.trim();
}

/**
 * The name of a stage or a salesperson, from a deal that has it: Odoo's request holds only the id. Said to be unknown
 * when no deal has it. `won` is whether that deal is won, as Odoo has every deal in a stage that means won.
 */
async function nameOf(gateway: unknown, id: "stage_id" | "user_id", name: "stage" | "ownerName", value: unknown): Promise<{ name: string | null; won: boolean }> {
  if (value === undefined) return { name: null, won: false };
  const rows = await read(gateway, `the name of ${id} ${value}`,
    `MATCH (book:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.${id} = $id RETURN l.${name} AS name, l.status AS status, l.expected_revenue AS worth ORDER BY worth DESC LIMIT 1`, { id: value });
  return { name: text(rows[0]?.name) ?? "of unknown name, as no deal has it", won: rows[0]?.status === "won" };
}

/** The one record a command is about, read from Odoo rather than taken from the object, which the caller supplies. */
async function record(gateway: unknown, what: string, cypher: string, id: number): Promise<Row> {
  const rows = await read(gateway, what, cypher, { id: String(id) });
  if (rows.length === 0) throw new Error(`${what} (${id}) is not in Odoo, so nothing was sent`);
  return rows[0];
}

/** Odoo stores datetimes in UTC as `YYYY-MM-DD HH:MM:SS`. */
function odooDateTime(d: Date): string {
  return d.toISOString().replace("T", " ").slice(0, 19);
}

/** The record's Odoo id. The graph carries ids as strings; Odoo's own are integers. */
function odooId(id: unknown): number {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not an Odoo record id: '${String(id)}'`);
  return n;
}

/* Graph navigation, which customers and deals share. */
class Navigable extends Entity {
  declare id: string;

  /**
   * Who/what this entity is connected to, related to, or works with in the knowledge graph. Inherited by every pack type, so a new type is graph- navigable for free. Walks outward `hops` (1–3, default 1); optionally filter relationship types (CSV) and cap with `limit`. Returns the connected nodes nearest-first; empty if this node isn't persisted yet.
   */
  @Reads()
  async neighbors(args?: { hops?: number; relTypes?: string; limit?: number }): Promise<Neighbor[]> {
    return kg(this.gateway).neighbors({ id: this.id, ...(args ?? {}) });
  }
}

/** What can be done to a customer from wherever it was found. */
export class OdooCustomerCommands extends Navigable {
  /** Add an internal note, in plain text, to the customer's history. It is added at once, without asking the owner, and again each time it is called. It is for colleagues, and Odoo doesn't email it to the customer; those who follow the customer's notes are told. It carries the name of the Odoo user Worlds signs in as, not of whoever or whatever wrote it. */
  async addNote(text: string): Promise<CreatedOutcome> {
    return created(await odoo(this.gateway).partnerMessagePost({
      body: { ids: [odooId(this.id)], body: someText(text, "a note"), message_type: "comment" },
    }));
  }

  /** Schedule follow-up work on the customer, due on a day. It takes no assignee: a person assigns it in Odoo, unless its activity type has a default user there, who is then told. It is scheduled at once, without asking the owner, and again each time it is called. */
  async scheduleFollowUp(followUp: FollowUp): Promise<CreatedOutcome> {
    return created(await odoo(this.gateway).partnerActivitySchedule({ body: activityBody(odooId(this.id), followUp) }));
  }

  /** Book a call with the customer in Odoo's calendar. The customer is emailed no invitation unless asked for, except by an Outlook calendar synced with Odoo. The owner is asked every time: until they approve, nothing is booked and the answer is `sent: false`, `status: "pending"`. Calling again with the same details books nothing and says where that request stands: `approved` means it was booked when they approved it, even long ago. */
  async bookCall(call: CallBooking): Promise<CreatedOutcome> {
    const title = someText(call?.title, "a call's title");
    /* Only this form: a Date also takes 01/02/2027, as an American day, and moves February 30 to March. */
    const [, day, time, offset] = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d:\d\d)?$/i.exec(call.start) ?? [];
    const start = new Date(day ? `${dayOf(day, "start")}T${time}${offset ?? "Z"}` : NaN);
    if (Number.isNaN(start.getTime())) throw new Error(`start is not a date-time: '${call.start}'`);
    const minutes = call.minutes ?? 30;
    if (!(minutes > 0)) throw new Error(`minutes must be more than 0, got '${minutes}'`);
    const id = odooId(this.id);
    const c = await record(this.gateway, "this customer", `${PARTNER} RETURN c.name AS name, c.email AS email LIMIT ${CAP}`, id);
    const email = text(c.email);
    return created(await asked(this.gateway).calendarEventCreate({
      body: {
        vals_list: [{
          start: odooDateTime(start),
          name: title,
          /* A plain list, which Odoo's calendar reads as the attendees to set. Its [[6, 0, [id]]] mixes numbers and a list, which no operation can declare. */
          partner_ids: [id],
          stop: odooDateTime(new Date(start.getTime() + minutes * 60_000)),
          ...(call.description ? { description: call.description } : {}),
        }],
        /* What matters most first: a request's one line shows only the beginning. */
        context: {
          invites: call.sendInvitation === true ? "the customer" : "nobody",
          customer: `${text(c.name) ?? id} ${email ? `<${email}>` : "(no email address)"}`,
          /* Odoo's own `start` and `stop` don't say that they are UTC. */
          when: `${odooDateTime(start).slice(0, 16)} UTC, for ${minutes} minutes`,
          no_mail_to_attendees: call.sendInvitation !== true,
          /* The same, for the Google calendar of the key's user when Odoo syncs it: it would invite the customer itself. */
          send_updates: call.sendInvitation === true,
        },
      },
    }));
  }
}

/** What can be done to a deal once found. */
export class OdooLeadCommands extends Navigable {
  /** Schedule follow-up work on the deal, due on a day. It takes no assignee: a person assigns it in Odoo, unless its activity type has a default user there, who is then told. It is scheduled at once, without asking the owner, and again each time it is called. */
  async scheduleFollowUp(followUp: FollowUp): Promise<CreatedOutcome> {
    return created(await odoo(this.gateway).leadActivitySchedule({ body: activityBody(odooId(this.id), followUp) }));
  }

  /**
   * Overwrite fields on the deal: title, stage, expected revenue, probability (a percent), expected closing day, salesperson, priority. The owner is asked every time, and shown the deal, its customer and what the fields hold now: until they approve, nothing is changed and the answer is `sent: false`, `status: "pending"`. An approved change is written as it was asked for, whatever became of the deal in between. A stage that means won also sets the probability to 100, so no other can be given with it. A new salesperson is emailed, and may bring their own sales team, and with it another stage. Calling again asks nobody while the deal is as it was, and says where that request stands, or `unchanged` once the deal has these values. If it has changed back since they approved, they are asked again.
   */
  async update(fields: DealChange): Promise<UpdateOutcome> {
    /* In one order whatever the caller's, so that the same change asked for twice is one request. */
    const changes = Object.entries(fields ?? {}).filter(([, value]) => value !== undefined).sort() as [keyof DealChange, unknown][];
    if (changes.length === 0) throw new Error("update needs at least one field");
    for (const [field, value] of changes) {
      if (!Object.hasOwn(CHANGES, field)) throw new Error(`update cannot change '${field}', only ${Object.keys(CHANGES).join(", ")}`);
      if (!CHANGES[field].ok(value)) throw new Error(`${field} takes ${CHANGES[field].takes}, got ${JSON.stringify(value)}`);
    }
    const id = odooId(this.id);
    const now = await record(this.gateway, "this deal", DEAL_NOW, id);
    const said = (deal: Row) => changes.map(([field]) => CHANGES[field].held(deal)).join(", ");
    const was = said(now);
    if (changes.every(([field, value]) => text(now[field]) !== null && (typeof value === "number" ? num(now[field]) === value : text(now[field]) === value))) {
      return { sent: false, status: "unchanged", request: null, note: "the deal holds these values already, so nobody was asked and nothing was sent", was };
    }
    const vals = Object.fromEntries(changes);
    const stage = await nameOf(this.gateway, "stage_id", "stage", vals.stage_id);
    /* Odoo would write 100 over it, or refuse it, and either only after the owner approved something else. */
    if (vals.probability !== undefined && vals.probability !== 100 && (vals.stage_id === undefined ? now.status === "won" : stage.won)) {
      throw new Error("the deal's stage means won, where Odoo keeps the probability at 100, so nothing was sent");
    }
    const owner = await nameOf(this.gateway, "user_id", "ownerName", vals.user_id);
    const becomes = said({ ...now, ...vals, stage: stage.name, wins: stage.won, owner: owner.name });
    const context = {
      deal: `${text(now.name) ?? id} (${text(now.status) ?? "status unknown"})`,
      customer: text(now.customer) ?? named(null, now.customer_id),
      becomes,
      was,
    };
    const ask = async (context: object) => outcome(await asked(this.gateway).leadWrite({ body: { ids: [id], vals, context } }));
    /* `was` also tells this change from an earlier one to the same values, which the host would answer with that one's request. */
    let answer = await ask(context);
    /* Such a one was approved and written, and the deal has changed back since: this is another change, so it says so. */
    while (answer.status === "approved") answer = await ask({ ...context, was: `${was} (again, since request ${answer.request})` });
    return { ...answer, was };
  }
}
