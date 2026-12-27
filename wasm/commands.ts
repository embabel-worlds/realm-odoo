/*
 * What can be done to an Odoo customer or deal, carried over unchanged from src/api/ (customer.ts,
 * lead.ts and odoo.ts), where the compiled bundle declares them. A realm.ts realm builds its types
 * from wasm/handlers.ts and not from that bundle, so the same commands live here too, with the same
 * names, arguments, doc comments and Odoo calls; the types in handlers.ts extend these classes.
 *
 * Each calls one of the realm's write operations in apis/odoo-json2.json, which a world can hold
 * for a person's approval or refuse.
 */
import { Entity } from "@embabel/realm-types";

export interface FollowUp {
  /** What needs doing, as it will read in the assignee's list. */
  summary: string;
  /** The due date, `YYYY-MM-DD`. */
  due: string;
  /** More detail, shown with the activity. */
  note?: string;
  /** The Odoo user it is assigned to. Without one the activity is unassigned. */
  assigneeUserId?: number;
  /** A to-do, or a call to make. Defaults to a to-do. */
  kind?: "todo" | "call";
}

export interface CallBooking {
  /** What the meeting is called in the calendar. */
  title: string;
  /** When it starts, as an ISO date-time; read as UTC when it carries no offset. */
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

interface Neighbor {
  id: string;
  label: string;
  name?: string;
  hops: number;
  relPath?: string[];
}

/* The gateway these commands call; `this.gateway` is untyped in a realm's own classes. */
const odoo = (gateway: unknown) => (gateway as { odoo: Record<string, (args: unknown) => Promise<unknown>> }).odoo;
const kg = (gateway: unknown) => (gateway as { kg: { neighbors(args: unknown): Promise<Neighbor[]> } }).kg;

function activityArgs(id: number, f: FollowUp) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.due)) throw new Error(`due must be YYYY-MM-DD, got '${f.due}'`);
  return {
    ids: [id],
    summary: f.summary,
    date_deadline: f.due,
    ...(f.note ? { note: f.note } : {}),
    ...(f.assigneeUserId ? { user_id: f.assigneeUserId } : {}),
    act_type_xmlid: f.kind === "call" ? "mail.mail_activity_data_call" : "mail.mail_activity_data_todo",
  };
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

/** Graph navigation, as every compiled-tier type inherited it. */
class Navigable extends Entity {
  declare id: string;

  /**
   * Who/what this entity is connected to, related to, or works with in the knowledge graph. Inherited by every pack type, so a new type is graph- navigable for free. Walks outward `hops` (1–3, default 1); optionally filter relationship types (CSV) and cap with `limit`. Returns the connected nodes nearest-first; empty if this node isn't persisted yet.
   */
  async neighbors(args?: { hops?: number; relTypes?: string; limit?: number }): Promise<Neighbor[]> {
    return kg(this.gateway).neighbors({ id: this.id, ...(args ?? {}) });
  }
}

/** What can be done to a customer from wherever it was found. */
export class OdooCustomerCommands extends Navigable {
  /** Add an internal note to the customer's history. The customer never sees it; nobody is emailed. */
  async addNote(text: string): Promise<number> {
    const r = await odoo(this.gateway).partnerMessagePost({
      ids: [odooId(this.id)], body: text, message_type: "comment", subtype_xmlid: "mail.mt_note",
    });
    return (Array.isArray(r) ? r[0] : r) as number;
  }

  /** Schedule follow-up work on the customer, due on a date, optionally assigned to someone. */
  async scheduleFollowUp(followUp: FollowUp): Promise<number> {
    const ids = await odoo(this.gateway).partnerActivitySchedule(activityArgs(odooId(this.id), followUp));
    /* A list of new ids when Odoo was called; anything else, a request a person must approve first, is passed back as it came. */
    return (Array.isArray(ids) ? ids[0] : ids) as number;
  }

  /** Book a call with the customer in Odoo's calendar. No invitation is sent unless asked for. */
  async bookCall(call: CallBooking): Promise<number> {
    const start = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(call.start) ? call.start : `${call.start}Z`);
    if (Number.isNaN(start.getTime())) throw new Error(`start is not a date-time: '${call.start}'`);
    const stop = new Date(start.getTime() + (call.minutes ?? 30) * 60_000);
    const ids = (await odoo(this.gateway).calendarEventCreate({
      vals_list: [{
        name: call.title,
        start: odooDateTime(start),
        stop: odooDateTime(stop),
        partner_ids: [[6, 0, [odooId(this.id)]]],
        ...(call.description ? { description: call.description } : {}),
      }],
      ...(call.sendInvitation ? {} : { context: { no_mail_to_attendees: true } }),
    })) as number[];
    return ids[0];
  }
}

/** What can be done to a deal once found. */
export class OdooLeadCommands extends Navigable {
  /** Schedule follow-up work on the deal, due on a date, optionally assigned to someone. */
  async scheduleFollowUp(followUp: FollowUp): Promise<number> {
    const ids = await odoo(this.gateway).leadActivitySchedule(activityArgs(odooId(this.id), followUp));
    return (Array.isArray(ids) ? ids[0] : ids) as number;
  }

  /**
   * Overwrite fields on the deal: stage, expected revenue, probability, close date. What was there
   * is not kept, so this is the call a world is most likely to refuse.
   */
  async update(fields: Record<string, unknown>): Promise<boolean> {
    if (Object.keys(fields).length === 0) throw new Error("update needs at least one field");
    return (await odoo(this.gateway).leadWrite({ ids: [odooId(this.id)], vals: fields })) as boolean;
  }
}
