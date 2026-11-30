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
 * Money is a value of one currency, major units, and is never added across currencies.
 */
import { OdooCustomerCommands, OdooLeadCommands } from "./commands.ts";
import { Entity } from "@embabel/realm-types";
import { asOfDay, CAP, daysBetween, money, num, read, text, uncapped } from "./read.ts";
import type { Row } from "./read.ts";

/* A partner by id, through the door that reaches every partner, companies and people alike. */
const PARTNER = "MATCH (book:OdooBook {scope:'all'})-[:HAS_PARTNER]->(c:OdooCustomer) WHERE c.id = $id";
/* A deal by id, through the door that reaches every deal, open, won and lost (archived). */
const DEAL = "MATCH (book:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.id = $id";
const ACTIVITY = "MATCH (book:OdooBook {scope:'all'})-[:HAS_ACTIVITY]->(a:OdooActivity)";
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

/** One amount per currency, the only way money is added here. */
function perCurrency(items: { amount: number | null; currency: string | null }[]): Money[] {
  const totals = new Map<string, Money>();
  for (const { amount, currency } of items) {
    const m = totals.get(currency ?? "") ?? { amount: 0, currency };
    m.amount = money(m.amount + (amount ?? 0));
    totals.set(currency ?? "", m);
  }
  return [...totals.values()].sort((a, b) => b.amount - a.amount);
}

const said = (ms: Money[]) => ms.map((m) => `${m.amount.toFixed(2)} ${m.currency ?? ""}`.trim()).join(" and ");

/** An Odoo id as the graph holds it (text) and as Odoo's own fields hold it (an integer). */
function ids(value: unknown): { text: string; int: number } {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`not an Odoo record: the object has no id; find one with a query first (${JSON.stringify(value)})`);
  return { text: String(n), int: n };
}

/*
 * The rule OdooInvoice declares: every OdooInvoice is posted and not fully paid, and it is
 * overdue once its due date is before today. In arrears is at least one overdue invoice.
 */
function standingOf(rows: Row[], asOf: string): Standing {
  const unpaid = rows.map((r) => ({ number: text(r.number), dueOn: text(r.dueOn), owed: { amount: money(num(r.owed) ?? 0), currency: text(r.currency) } }));
  const overdue = unpaid
    .filter((i) => i.dueOn !== null && i.dueOn < asOf)
    .map((i) => ({ ...i, daysOverdue: daysBetween(i.dueOn as string, asOf) }))
    .sort((a, b) => (a.dueOn as string).localeCompare(b.dueOn as string));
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
  declare is_company: string;

  /**
   * Whether this partner is in good standing or in arrears, by how much and since when. The rule
   * is OdooInvoice's: a posted invoice with something still owed is unpaid, and it is overdue
   * once its due date is before asOf (YYYY-MM-DD, today's UTC day when left out). In arrears
   * means at least one overdue invoice; since is the oldest overdue due date; arrears and
   * outstanding (all still owed, due or not) are money per currency, never added across. Owing
   * what is not yet due is good standing. Invoices made out to its people are theirs.
   */
  async standing(args?: { asOf?: string }): Promise<Standing> {
    const rows = await read(this.gateway, "this partner's unpaid invoices",
      `${PARTNER} MATCH (c:OdooCustomer)-[:HAS_UNPAID_INVOICE]->(i:OdooInvoice) RETURN ${INVOICE_COLUMNS} LIMIT ${CAP}`, { id: ids(this.id).text });
    return standingOf(uncapped(rows, "this partner's unpaid invoices"), asOfDay(args?.asOf));
  }

  /**
   * What the business has riding on this partner, per currency: owed (what its posted unpaid
   * invoices still owe), openPipeline (its open deals' expected revenue) and weightedPipeline
   * (expected revenue times the 0 to 1 probability, the vocabulary's weighted pipeline), with the
   * counts. The figures OdooAccountSnapshot shows, kept per currency.
   */
  async exposure() {
    const id = ids(this.id).text;
    const invoices = await read(this.gateway, "this partner's unpaid invoices",
      `${PARTNER} MATCH (c:OdooCustomer)-[:HAS_UNPAID_INVOICE]->(i:OdooInvoice) RETURN i.currency AS currency, i.amount_residual AS owed LIMIT ${CAP}`, { id });
    const deals = await read(this.gateway, "this partner's deals",
      `${PARTNER} MATCH (c:OdooCustomer)-[:HAS_OPPORTUNITY]->(l:OdooLead) WHERE l.status = 'open'
       RETURN l.currency AS currency, l.amount AS amount, l.probability AS probability LIMIT ${CAP}`, { id });
    const open = uncapped(deals, "this partner's open deals");
    return {
      owed: perCurrency(uncapped(invoices, "this partner's unpaid invoices").map((r) => ({ amount: num(r.owed), currency: text(r.currency) }))),
      unpaidInvoices: invoices.length,
      openPipeline: perCurrency(open.map((r) => ({ amount: num(r.amount), currency: text(r.currency) }))),
      weightedPipeline: perCurrency(open.map((r) => ({ amount: (num(r.amount) ?? 0) * (num(r.probability) ?? 0), currency: text(r.currency) }))),
      openDeals: open.length,
    };
  }

  /**
   * Whether anybody has picked this account up, by the vocabulary's rule for FollowUp: an account
   * with a follow-up is one somebody has picked up; with none, nobody has. Activities scheduled on
   * the partner and on any of its deals count (Odoo removes done ones, so each is still to do);
   * overdue are those due before asOf (YYYY-MM-DD, today's UTC day when left out). next is the
   * soonest due.
   */
  async attention(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const id = ids(this.id);
    const own = await read(this.gateway, "this partner's activities",
      `${ACTIVITY} WHERE a.res_model = 'res.partner' AND a.res_id = $id RETURN ${ACTIVITY_COLUMNS} LIMIT ${CAP}`, { id: id.int });
    const dealRows = await read(this.gateway, "this partner's deals",
      `${PARTNER} MATCH (c:OdooCustomer)-[:HAS_OPPORTUNITY]->(l:OdooLead) RETURN l.id AS id LIMIT ${CAP}`, { id: id.text });
    const dealIds = uncapped(dealRows, "this partner's deals").map((r) => Number(r.id)).filter((n) => Number.isInteger(n));
    const onDeals = dealIds.length === 0 ? [] : await read(this.gateway, "the activities on this partner's deals",
      `${ACTIVITY} WHERE a.res_model = 'crm.lead' AND a.res_id IN $ids RETURN ${ACTIVITY_COLUMNS} LIMIT ${CAP}`, { ids: dealIds });
    const all = [
      ...uncapped(own, "this partner's activities").map((r) => ({ r, on: "partner" as const })),
      ...uncapped(onDeals, "the activities on this partner's deals").map((r) => ({ r, on: "deal" as const })),
    ].map(({ r, on }) => ({ id: text(r.id), title: text(r.title), kind: text(r.kind), dueOn: text(r.dueOn), owner: text(r.owner), on, record: text(r.recordName) }))
      .sort((a, b) => (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999") || Number(a.id) - Number(b.id));
    const overdue = all.filter((f) => f.dueOn !== null && f.dueOn < asOf);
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
   * This company's group: its parent company (null at the top), and every company Odoo files
   * beneath it up to four levels down, as OdooCompanyGroupById reads them (SUBSIDIARY_OF up,
   * HAS_SUBSIDIARY down), each with its depth and the chain of names that reaches it. Companies
   * only; a person has no group.
   */
  async group() {
    const id = ids(this.id).text;
    const COMPANY = "MATCH (book:OdooBook {scope:'all'})-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.id = $id";
    /* Two reads, not the group view: the view's two optional hops together report a failed probe for a company with no parent. */
    const up = await read(this.gateway, "this company's parent",
      `${COMPANY} OPTIONAL MATCH (c:OdooCustomer)-[:SUBSIDIARY_OF]->(p:OdooCustomer)
       RETURN c.id AS companyId, c.name AS company, c.website AS website, p.id AS parentId, p.name AS parent LIMIT ${CAP}`, { id });
    if (up.length === 0) throw new Error(`${text(this.name) ?? this.id} is not a company Odoo knows, so it has no group`);
    const down = await read(this.gateway, "this company's subsidiaries",
      `${COMPANY} MATCH path = (c:OdooCustomer)-[:HAS_SUBSIDIARY*1..4]->(s:OdooCustomer)
       RETURN s.id AS id, s.name AS name, s.website AS website, s.relationship AS relationship,
              length(path) AS depth, [n IN nodes(path) | n.name] AS chain
       ORDER BY depth, name LIMIT ${CAP}`, { id });
    const head = up[0];
    return {
      company: { id: text(head.companyId), name: text(head.company), website: text(head.website) },
      parent: text(head.parentId) === null ? null : { id: text(head.parentId), name: text(head.parent) },
      subsidiaries: uncapped(down, "this company's subsidiaries").map((r) => ({
        id: text(r.id),
        name: text(r.name),
        website: text(r.website),
        relationship: text(r.relationship),
        depth: num(r.depth),
        chain: Array.isArray(r.chain) ? r.chain.map(text) : [],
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
   * Whether this deal has slipped: an open deal whose expected close date (closeOn, Odoo's
   * date_deadline while open) is before asOf (YYYY-MM-DD, today's UTC day when left out) has, by
   * daysPastExpectedClose. Beside it, the facts a manager judges staleness by, with no threshold
   * applied since none is declared: the stage, daysInStage since Odoo last moved it, and
   * daysSinceLastNote since the newest note or email in its chatter (null when it has none). A won
   * or lost deal never slips.
   */
  async isSlipping(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const rows = await read(this.gateway, "this deal",
      `${DEAL} OPTIONAL MATCH (l:OdooLead)-[:HAS_MESSAGE]->(m:OdooMessage)
       RETURN l.title AS title, l.status AS status, l.closeOn AS closeOn, l.stage AS stage,
              l.date_last_stage_update AS stageSince, max(m.date) AS lastNoteAt LIMIT ${CAP}`, { id: ids(this.id).text });
    if (rows.length === 0) throw new Error(`deal ${this.id} is not in Odoo`);
    const d = rows[0];
    const status = text(d.status);
    const closeOn = text(d.closeOn)?.slice(0, 10) ?? null;
    const past = status === "open" && closeOn !== null ? daysBetween(closeOn, asOf) : 0;
    const stageSince = text(d.stageSince);
    const lastNoteAt = text(d.lastNoteAt);
    const reasons: string[] = [];
    if (status !== "open") reasons.push(`the deal is ${status ?? "of unknown status"}, not open, so it cannot slip`);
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
   * asOf (YYYY-MM-DD) is today's UTC day when left out.
   */
  async customerStanding(args?: { asOf?: string }): Promise<Standing> {
    const rows = await read(this.gateway, "this deal's customer's unpaid invoices",
      `${DEAL} MATCH (l:OdooLead)-[:CUSTOMER_OWES]->(i:OdooInvoice) RETURN ${INVOICE_COLUMNS} LIMIT ${CAP}`, { id: ids(this.id).text });
    return standingOf(uncapped(rows, "this deal's customer's unpaid invoices"), asOfDay(args?.asOf));
  }
}

/**
 * One posted Odoo customer invoice not yet fully paid. Find a company's with
 * `MATCH (c:OdooCustomer)-[:HAS_UNPAID_INVOICE]->(i:OdooInvoice) WHERE c.name = 'Acme Corp' RETURN i`.
 */
export class OdooInvoice extends Entity {
  declare name: string;
  declare amount_residual: number;
  declare currency: string;
  declare invoice_date_due: string;

  /**
   * Whether this invoice is overdue, by the type's own rule: overdue means due (invoice_date_due)
   * before asOf (YYYY-MM-DD, today's UTC day when left out). Every OdooInvoice is posted and not
   * fully paid, so owed (amount_residual, money in its currency) is still owed either way.
   */
  async isOverdue(args?: { asOf?: string }) {
    const asOf = asOfDay(args?.asOf);
    const dueOn = text(this.invoice_date_due)?.slice(0, 10) ?? null;
    const late = dueOn !== null ? daysBetween(dueOn, asOf) : 0;
    return {
      number: text(this.name),
      overdue: late > 0,
      daysOverdue: Math.max(0, late),
      dueOn,
      owed: { amount: money(num(this.amount_residual) ?? 0), currency: text(this.currency) },
      asOf,
    };
  }
}
