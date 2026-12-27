/*
 * Odoo's records as objects that answer for themselves.
 *
 *   MATCH (b:OdooBook)-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.name = 'Acme Corp' RETURN c
 *   c.standing()  c.exposure()  c.attention()  c.group()
 *
 * Each class is one of this realm's types; each public method answers a question the business asks
 * of the record and applies a rule this realm or the business vocabulary already declares, quoted
 * in its doc comment. Where no rule is declared the method returns the facts the decision needs and
 * no verdict. A method reads this realm's own types through `this.gateway.realm.query`, starting
 * from the object's own id, so it is a keyed read and never a sweep of the book.
 *
 * The doors leave nothing out: every kind and state of invoice, every deal and unqualified lead,
 * done activities, what Odoo logged itself. So each statement says which it means, in the words the
 * realm's views use. A record that should lead to another and doesn't is refused, never left out.
 *
 * Every method here only reads, and says so with `@Reads()`: the host then dispatches it with writes
 * refused and leaves the entity it was called on as it was, rather than reading it again afterwards.
 *
 * Money is a value of one currency, major units, and is never added across currencies.
 */
import { OdooCustomerCommands, OdooLeadCommands } from "./commands.ts";
import { Entity, Reads } from "@embabel/realm-types";
import { amount, asOfDay, CAP, currencyOf, day, daysBetween, flag, money, num, read, text, uncapped } from "./read.ts";
import type { Row } from "./read.ts";

/* A partner by id, through the door that reaches every partner, companies and people alike. */
const PARTNER = "MATCH (book:OdooBook {scope:'all'})-[:HAS_PARTNER]->(c:OdooCustomer) WHERE c.id = $id";
/* A deal by id, through the door that reaches every deal, open, won and lost (archived). */
const DEAL = "MATCH (book:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.id = $id";
const ACTIVITY = "MATCH (book:OdooBook {scope:'all'})-[:HAS_ACTIVITY]->(a:OdooActivity)";
/* Still owed to us, as every view says it: a customer invoice, posted, with something left to pay. */
const OWED = "i.move_type = 'out_invoice' AND i.state = 'posted' AND i.amount_residual > 0";
/* A deal, as every view says it, and not an unqualified lead. */
const OPPORTUNITY = "l.type = 'opportunity'";
/* Odoo's other kinds of account.move. */
const NOT_CUSTOMER_INVOICES = ["entry", "out_refund", "in_invoice", "in_refund", "out_receipt", "in_receipt"];
const ACTIVITY_COLUMNS = `a.id AS id, a.title AS title, a.kind AS kind, a.dueOn AS dueOn, a.ownerName AS owner,
  a.res_id AS recordId, a.res_name AS recordName`;
const INVOICE_COLUMNS = `i.id AS id, i.name AS number, i.currency AS currency, i.amount_residual AS owed,
  i.invoice_date_due AS dueOn`;

/** An amount of one currency, major units. */
interface Money {
  amount: number;
  currency: string | null;
}

/** A partner's standing with us, with the invoices and reasons behind it. */
interface Standing {
  standing: "good" | "in-arrears";
  since: string | null;
  daysInArrears: number;
  arrears: Money[];
  outstanding: Money[];
  unpaidInvoices: number;
  overdueInvoices: { number: string | null; dueOn: string | null; daysOverdue: number; owed: Money }[];
  reasons: string[];
  asOf: string;
}

/** One amount per currency, the only way money is added here, rounded once it is added. */
function perCurrency(items: Money[]): Money[] {
  const totals = new Map<string, Money>();
  for (const { amount, currency } of items) {
    const m = totals.get(currency ?? "") ?? { amount: 0, currency };
    m.amount += amount;
    totals.set(currency ?? "", m);
  }
  return [...totals.values()].map((m) => ({ ...m, amount: money(m.amount) })).sort((a, b) => b.amount - a.amount);
}

/* As many places as the amount has: a whole one shows none, and any other at least two. */
const places = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(Math.max(2, String(v).split(".")[1]?.length ?? 0)));
const said = (ms: Money[]) => ms.map((m) => `${places(m.amount)} ${m.currency ?? ""}`.trim()).join(" and ");

/* What an invoice still owes, and what a deal is worth. */
const invoiceNamed = (r: Row): string => `invoice ${text(r.number) ?? text(r.id)}`;
const owed = (r: Row): Money => ({ amount: amount(r.owed, `amount owed on ${invoiceNamed(r)}`), currency: currencyOf(r.currency, invoiceNamed(r)) });
const worth = (r: Row): Money => ({ amount: amount(r.amount, `expected revenue on deal ${text(r.id)}`), currency: currencyOf(r.currency, `deal ${text(r.id)}`) });

/** An Odoo id as the graph holds it (text) and as Odoo's own fields hold it (an integer). */
function ids(value: unknown): { text: string; int: number } {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not an Odoo record: the object has no id; find one with a query first (${JSON.stringify(value)})`);
  return { text: String(n), int: n };
}

/*
 * The records a partner or deal leads to by an optional hop: none when `id` is empty on its one row.
 * No row at all means the partner or deal itself was not found, which is not the same as having none.
 */
function linked(rows: Row[], id: string, what: string, record: string): Row[] {
  if (rows.length === 0) throw new Error(`${record} is not in Odoo`);
  return uncapped(rows, what).filter((r) => text(r[id]) !== null);
}

/*
 * OdooInvoice's rule: a posted customer invoice with something left to pay is owed, and it is
 * overdue once its due date is before today. In arrears is at least one overdue invoice.
 */
function standingOf(rows: Row[], asOf: string): Standing {
  const unpaid = rows.map((r) => ({ number: text(r.number), dueOn: day(r.dueOn, `due date on ${invoiceNamed(r)}`), owed: owed(r) }));
  const overdue = unpaid
    .filter((i) => i.dueOn < asOf)
    .map((i) => ({ ...i, daysOverdue: daysBetween(i.dueOn, asOf) }))
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const outstanding = perCurrency(unpaid.map((i) => i.owed));
  const arrears = perCurrency(overdue.map((i) => i.owed));
  const since = overdue[0]?.dueOn ?? null;
  const reasons = overdue.length > 0
    ? [`${overdue.length} unpaid invoice${overdue.length === 1 ? " is" : "s are"} past due, ${said(arrears)}, the oldest due ${since}`]
    : unpaid.length > 0
      ? [`owes ${said(outstanding)} on ${unpaid.length} invoice${unpaid.length === 1 ? "" : "s"}, none of it past due`]
      : ["no posted invoice is unpaid"];
  return {
    standing: overdue.length > 0 ? "in-arrears" : "good",
    since,
    daysInArrears: since ? daysBetween(since, asOf) : 0,
    arrears,
    outstanding,
    unpaidInvoices: unpaid.length,
    overdueInvoices: overdue,
    reasons,
    asOf,
  };
}

/**
 * One Odoo partner (res.partner): a company, or a person filed under one. Find one by exact name:
 * `MATCH (b:OdooBook)-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.name = 'Acme Corp' RETURN c`.
 */
export class OdooCustomer extends OdooCustomerCommands {
  declare id: string;
  declare name: string;

  /**
   * Whether this partner is in good standing or in arrears, by how much and since when. The rule
   * is OdooInvoice's: a posted invoice with something still owed is unpaid, and it is overdue
   * once its due date is before asOf (YYYY-MM-DD, today's UTC day when left out). In arrears
   * means at least one overdue invoice; since is the oldest overdue due date; arrears and
   * outstanding (all still owed, due or not) are money per currency, never added across. Owing
   * what is not yet due is good standing. Credit notes are not deducted. Invoices made out to its
   * people or subsidiaries are theirs.
   */
  @Reads()
  async standing(args?: { asOf?: string }): Promise<Standing> {
    const what = "this partner's unpaid invoices";
    const id = ids(this.id).text;
    const rows = await read(this.gateway, what,
      `${PARTNER} OPTIONAL MATCH (c:OdooCustomer)-[:HAS_ANY_INVOICE]->(i:OdooInvoice) WHERE ${OWED}
       RETURN ${INVOICE_COLUMNS} LIMIT ${CAP}`, { id });
    return standingOf(linked(rows, "id", what, `partner ${id}`), asOfDay(args?.asOf));
  }

  /**
   * What the business has riding on this partner, per currency: owed (what its posted unpaid
   * invoices still owe), openPipeline (its open deals' expected revenue) and weightedPipeline
   * (expected revenue times the 0 to 1 probability, the vocabulary's weighted pipeline), with the
   * counts. The figures OdooAccountSnapshot shows, kept per currency: credit notes are not
   * deducted, and unqualified leads and archived deals are not in the pipeline.
   */
  @Reads()
  async exposure() {
    const id = ids(this.id).text;
    const invoiceRows = await read(this.gateway, "this partner's unpaid invoices",
      `${PARTNER} OPTIONAL MATCH (c:OdooCustomer)-[:HAS_ANY_INVOICE]->(i:OdooInvoice) WHERE ${OWED}
       RETURN i.id AS id, i.name AS number, i.currency AS currency, i.amount_residual AS owed LIMIT ${CAP}`, { id });
    const invoices = linked(invoiceRows, "id", "this partner's unpaid invoices", `partner ${id}`);
    const dealRows = await read(this.gateway, "this partner's open deals",
      `${PARTNER} OPTIONAL MATCH (c:OdooCustomer)-[:HAS_OPPORTUNITY]->(l:OdooLead)
       WHERE ${OPPORTUNITY} AND l.won_status = 'pending' AND l.active = true
       RETURN l.id AS id, l.currency AS currency, l.amount AS amount, l.probability AS probability LIMIT ${CAP}`, { id });
    const open = linked(dealRows, "id", "this partner's open deals", `partner ${id}`);
    return {
      owed: perCurrency(invoices.map(owed)),
      unpaidInvoices: invoices.length,
      openPipeline: perCurrency(open.map(worth)),
      weightedPipeline: perCurrency(open.map((r) => ({ ...worth(r), amount: worth(r).amount * amount(r.probability, `probability on deal ${text(r.id)}`) }))),
      openDeals: open.length,
    };
  }

  /**
   * Whether anybody has picked this account up, by the vocabulary's rule for FollowUp: an account
   * with a follow-up is one somebody has picked up; with none, nobody has. Activities scheduled on
   * the partner and on any of its deals and leads count, whatever their status, while still to do:
   * a done one that Odoo kept (archived) does not. Overdue are those due before asOf (YYYY-MM-DD,
   * today's UTC day when left out). next is the soonest due.
   */
  @Reads()
  async attention(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const id = ids(this.id);
    const own = await read(this.gateway, "this partner's activities",
      `${ACTIVITY} WHERE a.res_model = 'res.partner' AND a.res_id = $id AND a.archived = false RETURN ${ACTIVITY_COLUMNS} LIMIT ${CAP}`, { id: id.int });
    const dealRows = await read(this.gateway, "this partner's deals",
      `${PARTNER} OPTIONAL MATCH (c:OdooCustomer)-[:HAS_OPPORTUNITY]->(l:OdooLead) RETURN l.id AS id LIMIT ${CAP}`, { id: id.text });
    const dealIds = linked(dealRows, "id", "this partner's deals", `partner ${id.text}`).map((r) => ids(r.id).int);
    const onDeals = dealIds.length === 0 ? [] : await read(this.gateway, "the activities on this partner's deals",
      `${ACTIVITY} WHERE a.res_model = 'crm.lead' AND a.res_id IN $ids AND a.archived = false RETURN ${ACTIVITY_COLUMNS} LIMIT ${CAP}`, { ids: dealIds });
    const all = [
      ...uncapped(own, "this partner's activities").map((r) => ({ r, on: "partner" as const })),
      ...uncapped(onDeals, "the activities on this partner's deals").map((r) => ({ r, on: "deal" as const })),
    ].map(({ r, on }) => ({ id: text(r.id), title: text(r.title), kind: text(r.kind), dueOn: day(r.dueOn, `due date on activity ${text(r.id)}`), owner: text(r.owner), on, record: text(r.recordName) }))
      .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || Number(a.id) - Number(b.id));
    const overdue = all.filter((f) => f.dueOn < asOf);
    return {
      pickedUp: all.length > 0,
      openFollowUps: all.length,
      overdueFollowUps: overdue.length,
      next: all[0] ?? null,
      followUps: all,
      reason: all.length === 0 ? "nothing is scheduled on the account or its deals"
        : `${all.length} follow-up${all.length === 1 ? " is" : "s are"} scheduled${overdue.length ? `, ${overdue.length} of them overdue` : ""}`,
      asOf,
    };
  }

  /**
   * This company's group: its parent company (null at the top, SUBSIDIARY_OF one hop up) and the
   * companies Odoo files directly beneath it (HAS_SUBSIDIARY one hop down), by name. One level
   * each way: a subsidiary's own subsidiaries are its group(). Archived companies are here, marked
   * archived. Companies only; a person has no group.
   */
  @Reads()
  async group() {
    const id = ids(this.id).text;
    const COMPANY = "MATCH (book:OdooBook {scope:'all'})-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.id = $id";
    /* Two reads: the parent is optional, and a company with no parent must still answer with its subsidiaries. */
    const up = await read(this.gateway, "this company's parent",
      `${COMPANY} OPTIONAL MATCH (c:OdooCustomer)-[:SUBSIDIARY_OF]->(p:OdooCustomer)
       RETURN c.id AS companyId, c.name AS company, c.website AS website, c.active AS active, c.parentCompanyId AS filedUnder,
              p.id AS parentId, p.name AS parent, p.active AS parentActive LIMIT ${CAP}`, { id });
    if (up.length === 0) throw new Error(`${text(this.name) ?? this.id} is not a company Odoo knows, so it has no group`);
    const head = up[0];
    const filedUnder = text(head.filedUnder);
    if (filedUnder !== null && text(head.parentId) === null) throw new Error(`${text(head.company)}'s parent, company ${filedUnder}, could not be read, so its group is not known`);
    const down = await read(this.gateway, "this company's subsidiaries",
      `${COMPANY} MATCH (c:OdooCustomer)-[:HAS_SUBSIDIARY]->(s:OdooCustomer)
       RETURN s.id AS id, s.name AS name, s.website AS website, s.relationship AS relationship, s.active AS active
       ORDER BY name, id LIMIT ${CAP}`, { id });
    return {
      company: { id: text(head.companyId), name: text(head.company), website: text(head.website), archived: !flag(head.active, `whether ${text(head.company)} is archived`) },
      parent: text(head.parentId) === null ? null : { id: text(head.parentId), name: text(head.parent), archived: !flag(head.parentActive, `whether ${text(head.parent)} is archived`) },
      subsidiaries: uncapped(down, "this company's subsidiaries").map((r) => ({
        id: text(r.id),
        name: text(r.name),
        website: text(r.website),
        relationship: text(r.relationship),
        archived: !flag(r.active, `whether ${text(r.name)} is archived`),
      })),
    };
  }
}

/**
 * One Odoo CRM deal (crm.lead), open, won or lost. Find one by title:
 * `MATCH (b:OdooBook)-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.title = 'Acme renewal' RETURN l`.
 */
export class OdooLead extends OdooLeadCommands {
  declare id: string;
  declare title: string;

  /**
   * Whether this deal has slipped: an open deal whose expected close date (Odoo's
   * date_deadline) is before asOf (YYYY-MM-DD, today's UTC day when left out) has, by
   * daysPastExpectedClose. Beside it, the facts a manager judges staleness by, with no threshold
   * applied since none is declared: the stage, daysInStage since Odoo last moved it, and
   * daysSinceLastNote since the newest note or email a person wrote in its chatter (null when there
   * is none; what Odoo logged itself does not count). A won, lost or archived deal never slips.
   */
  @Reads()
  async isSlipping(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const rows = await read(this.gateway, "this deal",
      `${DEAL} OPTIONAL MATCH (l:OdooLead)-[:HAS_MESSAGE]->(m:OdooMessage) WHERE m.writtenBy = 'person'
       RETURN l.title AS title, l.status AS status, l.date_deadline AS closeOn, l.stage AS stage,
              l.date_last_stage_update AS stageSince, max(m.date) AS lastNoteAt LIMIT ${CAP}`, { id: ids(this.id).text });
    if (rows.length === 0) throw new Error(`deal ${this.id} is not in Odoo`);
    const d = rows[0];
    const status = text(d.status);
    if (status === null || !["open", "won", "lost", "archived"].includes(status)) throw new Error(`no status was read for deal ${this.id}, so whether it slipped is not known`);
    /* Empty is an answer here: Odoo lets an open deal have no expected close date. */
    const closeOn = text(d.closeOn) === null ? null : day(d.closeOn, `close date on deal ${this.id}`);
    const past = status === "open" && closeOn !== null ? daysBetween(closeOn, asOf) : 0;
    const stageSince = text(d.stageSince);
    const lastNoteAt = text(d.lastNoteAt);
    const reasons: string[] = [];
    if (status !== "open") reasons.push(`the deal is ${status}, not open, so it cannot slip`);
    else if (closeOn === null) reasons.push("the deal is open with no expected close date");
    else if (past > 0) reasons.push(`still open ${past} day${past === 1 ? "" : "s"} after its expected close date, ${closeOn}`);
    else reasons.push(`open and expected to close on ${closeOn}`);
    return {
      title: text(d.title),
      slipping: past > 0,
      status,
      expectedCloseOn: closeOn,
      daysPastExpectedClose: Math.max(0, past),
      stage: text(d.stage),
      daysInStage: stageSince ? daysBetween(stageSince, asOf) : null,
      daysSinceLastNote: lastNoteAt ? daysBetween(lastNoteAt, asOf) : null,
      reasons,
      asOf,
    };
  }

  /**
   * The standing of this deal's customer, by the rule OdooCustomer.standing() applies: good, or in
   * arrears when an invoice made out to the deal's partner is past its due date unpaid, with how
   * much per currency and since when. Whether we are selling more to a customer who has not paid.
   * A deal filed on a person gives that person's standing, not their company's.
   * asOf (YYYY-MM-DD) is today's UTC day when left out. Refused for a deal with no customer.
   */
  @Reads()
  async customerStanding(args?: { asOf?: string }): Promise<Standing> {
    const what = "this deal's customer's unpaid invoices";
    const id = ids(this.id).text;
    const rows = await read(this.gateway, what,
      `${DEAL} OPTIONAL MATCH (l:OdooLead)-[:LEAD_OF]->(c:OdooCustomer)
       OPTIONAL MATCH (c:OdooCustomer)-[:HAS_ANY_INVOICE]->(i:OdooInvoice) WHERE ${OWED}
       RETURN l.partner_id AS customerId, c.id AS foundId, ${INVOICE_COLUMNS} LIMIT ${CAP}`, { id });
    const invoices = linked(rows, "id", what, `deal ${id}`);
    const customerId = text(rows[0].customerId);
    if (customerId === null) throw new Error(`deal ${id} has no customer in Odoo, so there is no standing to give`);
    if (text(rows[0].foundId) === null) throw new Error(`deal ${id}'s customer, partner ${customerId}, could not be read, so no standing is given`);
    return standingOf(invoices, asOfDay(args?.asOf));
  }
}

/**
 * One Odoo invoice, credit note or bill, in any state. Find a company's unpaid ones with
 * `MATCH (b:OdooBook)-[:HAS_COMPANY]->(c:OdooCustomer)-[:HAS_ANY_INVOICE]->(i:OdooInvoice)
 * WHERE c.name = 'Acme Corp' AND i.move_type = 'out_invoice' AND i.state = 'posted' AND i.amount_residual > 0 RETURN i`.
 */
export class OdooInvoice extends Entity {
  declare name: string;
  declare amount_residual: number;
  declare currency: string;
  declare invoice_date_due: string;
  declare move_type: string;
  declare state: string;

  /**
   * Whether this invoice is overdue, by the type's own rule: still owed to us, and due
   * (invoice_date_due) before asOf (YYYY-MM-DD, today's UTC day when left out). Still owed is a
   * posted customer invoice with something left to pay (amount_residual, money in its currency);
   * for anything else (a draft, a paid invoice, a credit note, a supplier's bill) nothing is owed
   * to us, so it is never overdue. reason says which.
   */
  @Reads()
  async isOverdue(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const kind = text(this.move_type);
    const state = text(this.state);
    const residual = num(this.amount_residual);
    /* Either of these settles it, whatever else was not read. */
    let why = kind !== null && NOT_CUSTOMER_INVOICES.includes(kind) ? `it is not a customer invoice (${kind})` : state === "draft" || state === "cancel" ? `it is not posted (${state})` : null;
    if (why === null && (kind === null || state === null || residual === null)) {
      throw new Error(`cannot say whether ${text(this.name) ?? "this invoice"} is overdue: the object lacks its move_type, state or amount_residual; find it with a query that returns the whole invoice`);
    }
    if (why === null && (kind !== "out_invoice" || state !== "posted")) {
      throw new Error(`cannot say whether ${text(this.name) ?? "this invoice"} is overdue: Odoo's move_type ${kind} or state ${state} is not one this method knows`);
    }
    if (why === null && Number(residual) <= 0) why = "it is fully paid";
    /* Odoo dates every invoice it posts, so one still owed without a due date was not read. A draft may have none. */
    const dueOn = why === null ? day(this.invoice_date_due, `due date on ${text(this.name) ?? "this invoice"}`) : text(this.invoice_date_due)?.slice(0, 10) ?? null;
    const late = why === null && dueOn !== null ? daysBetween(dueOn, asOf) : 0;
    return {
      number: text(this.name),
      overdue: late > 0,
      daysOverdue: Math.max(0, late),
      dueOn,
      owed: { amount: why === null ? money(Number(residual)) : 0, currency: why === null ? currencyOf(this.currency, text(this.name) ?? "this invoice") : text(this.currency) },
      reason: why !== null ? `nothing is owed to us on it: ${why}` : late > 0 ? `still owed, ${late} day${late === 1 ? "" : "s"} past its due date, ${dueOn}`
        : `still owed, due on ${dueOn}`,
      asOf,
    };
  }
}
