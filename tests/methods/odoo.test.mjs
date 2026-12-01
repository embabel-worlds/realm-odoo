import { test } from "node:test";
import assert from "node:assert/strict";
import { OdooCustomer, OdooInvoice, OdooLead } from "../../wasm/handlers.ts";
import { instance, shape, stubGateway } from "./gateway.mjs";

const OWN = new Set(["OdooBook", "OdooCustomer", "OdooLead", "OdooInvoice", "OdooOrder", "OdooContact", "OdooMessage", "OdooMeeting", "OdooActivity", "OdooStagePipeline"]);

/* Every statement a method sent reads only this realm's labels and ends in LIMIT 512. */
function assertOwnReads(gateway) {
  for (const { cypher } of gateway.sent.filter((s) => s.cypher)) {
    const { labels, limit, unlabelled, anonymous } = shape(cypher);
    assert.deepEqual(anonymous, [], `every node is named: ${cypher}`);
    assert.deepEqual(unlabelled, [], `every node carries a label: ${cypher}`);
    for (const l of labels) assert.ok(OWN.has(l), `${l} is not one of this realm's types: ${cypher}`);
    assert.equal(limit, "512", cypher);
  }
}

const UNPAID = { rows: [
  { number: "INV/1", currency: "USD", owed: 100, dueOn: "2026-06-01" },
  { number: "INV/2", currency: "USD", owed: 20.5, dueOn: "2026-07-30" },
  { number: "INV/3", currency: "EUR", owed: 70, dueOn: "2026-05-01" },
], warnings: [] };

test("a partner with an invoice past due is in arrears, per currency, since the oldest due date", async () => {
  const g = stubGateway([["HAS_UNPAID_INVOICE", UNPAID]]);
  const s = await instance(OdooCustomer, { id: "42" }, g).standing({ asOf: "2026-06-27" });
  assert.equal(s.standing, "in-arrears");
  assert.equal(s.since, "2026-05-01");
  assert.equal(s.daysInArrears, 57);
  assert.deepEqual(s.arrears, [{ amount: 100, currency: "USD" }, { amount: 70, currency: "EUR" }]);
  assert.deepEqual(s.outstanding, [{ amount: 120.5, currency: "USD" }, { amount: 70, currency: "EUR" }]);
  assert.deepEqual(s.overdueInvoices.map((i) => [i.number, i.daysOverdue]), [["INV/3", 57], ["INV/1", 26]]);
  assert.deepEqual(g.sent[0].params, { id: "42" });
  assertOwnReads(g);
});

test("owing what is not yet due is good standing; due today is not overdue", async () => {
  const g = stubGateway([["HAS_UNPAID_INVOICE", { rows: [{ number: "X", currency: "USD", owed: 5, dueOn: "2026-06-27" }] }]]);
  const s = await instance(OdooCustomer, { id: "42" }, g).standing({ asOf: "2026-06-27" });
  assert.deepEqual([s.standing, s.since, s.arrears, s.outstanding], ["good", null, [], [{ amount: 5, currency: "USD" }]]);
});

test("a read the engine reports incomplete is refused, and a full cap is refused", async () => {
  const partial = stubGateway([["HAS_UNPAID_INVOICE", { rows: [], warnings: ["PARTIAL_RESULT: 1 of 2 key(s) were not fetched"] }]]);
  await assert.rejects(() => instance(OdooCustomer, { id: "42" }, partial).standing(), /could not be read in full/);
  const full = stubGateway([["HAS_UNPAID_INVOICE", { rows: Array.from({ length: 512 }, () => ({ owed: 1 })) }]]);
  await assert.rejects(() => instance(OdooCustomer, { id: "42" }, full).standing(), /more than 511/);
  await assert.rejects(() => instance(OdooCustomer, {}, full).standing(), /not an Odoo record/);
});

test("exposure keeps owed and open pipeline per currency, weighted by probability", async () => {
  const g = stubGateway([
    ["HAS_UNPAID_INVOICE", { rows: [{ currency: "USD", owed: 10 }, { currency: "EUR", owed: 5 }] }],
    ["HAS_OPPORTUNITY", { rows: [{ currency: "USD", amount: 1000, probability: 0.25 }, { currency: "USD", amount: 100, probability: 0.5 }] }],
  ]);
  const e = await instance(OdooCustomer, { id: "42" }, g).exposure();
  assert.deepEqual(e.owed, [{ amount: 10, currency: "USD" }, { amount: 5, currency: "EUR" }]);
  assert.deepEqual(e.openPipeline, [{ amount: 1100, currency: "USD" }]);
  assert.deepEqual(e.weightedPipeline, [{ amount: 300, currency: "USD" }]);
  assertOwnReads(g);
});

test("attention: picked up when anything is scheduled on the account or its deals", async () => {
  const g = stubGateway([
    ["a.res_model = 'res.partner'", { rows: [{ id: "5", title: "Call", dueOn: "2026-07-01" }] }],
    ["RETURN l.id AS id", { rows: [{ id: "7" }, { id: "8" }] }],
    ["a.res_model = 'crm.lead'", { rows: [{ id: "6", title: "Send quote", dueOn: "2026-06-20", recordName: "Big deal" }] }],
  ]);
  const a = await instance(OdooCustomer, { id: "42" }, g).attention({ asOf: "2026-06-27" });
  assert.deepEqual([a.pickedUp, a.openFollowUps, a.overdueFollowUps, a.next.id, a.next.on], [true, 2, 1, "6", "deal"]);
  assert.deepEqual(g.sent[0].params, { id: 42 });
  assert.deepEqual(g.sent[2].params, { ids: [7, 8] });
  const none = stubGateway([["a.res_model = 'res.partner'", { rows: [] }], ["RETURN l.id AS id", { rows: [] }]]);
  const n = await instance(OdooCustomer, { id: "42" }, none).attention();
  assert.deepEqual([n.pickedUp, n.next], [false, null]);
  assert.equal(none.sent.length, 2);
  assertOwnReads(g);
});

test("group reads the parent one hop up and the direct subsidiaries one hop down", async () => {
  const g = stubGateway([
    ["SUBSIDIARY_OF", { rows: [{ companyId: "42", company: "Acme", parentId: null }] }],
    ["HAS_SUBSIDIARY]", { rows: [{ id: "43", name: "Acme UK", relationship: "customer" }, { id: "44", name: "Acme US" }] }],
  ]);
  const r = await instance(OdooCustomer, { id: "42" }, g).group();
  assert.equal(r.parent, null);
  assert.deepEqual(r.subsidiaries.map((s) => [s.id, s.name, s.relationship]), [["43", "Acme UK", "customer"], ["44", "Acme US", null]]);
  assert.deepEqual(g.sent.map((s) => s.params), [{ id: "42" }, { id: "42" }]);
  for (const { cypher } of g.sent) assert.ok(!/\*\d|\[\s*\w+\s+IN\b/.test(cypher), `fixed-length, no list comprehension: ${cypher}`);
  assertOwnReads(g);
  await assert.rejects(() => instance(OdooCustomer, { id: "42" }, stubGateway([["SUBSIDIARY_OF", { rows: [] }]])).group(), /not a company/);
});

test("an open deal past its deadline is slipping, with stage and chatter facts", async () => {
  const g = stubGateway([["HAS_MESSAGE", { rows: [{ title: "Big", status: "open", closeOn: "2026-06-20", stage: "Proposition", stageSince: "2026-05-28 10:00:00", lastNoteAt: "2026-06-17 09:00:00" }] }]]);
  const s = await instance(OdooLead, { id: "7" }, g).isSlipping({ asOf: "2026-06-27" });
  assert.deepEqual([s.slipping, s.daysPastExpectedClose, s.daysInStage, s.daysSinceLastNote], [true, 7, 30, 10]);
  const won = stubGateway([["HAS_MESSAGE", { rows: [{ status: "won", closeOn: "2026-01-01" }] }]]);
  assert.equal((await instance(OdooLead, { id: "7" }, won).isSlipping({ asOf: "2026-06-27" })).slipping, false);
  assertOwnReads(g);
});

test("a deal's customer standing comes through CUSTOMER_OWES", async () => {
  const g = stubGateway([["CUSTOMER_OWES", UNPAID]]);
  const s = await instance(OdooLead, { id: "7" }, g).customerStanding({ asOf: "2026-06-27" });
  assert.equal(s.standing, "in-arrears");
  assertOwnReads(g);
});

test("an invoice is overdue once its due date is before asOf", async () => {
  const i = await instance(OdooInvoice, { name: "INV/1", amount_residual: 12.5, currency: "USD", invoice_date_due: "2026-06-20" }, stubGateway([])).isOverdue({ asOf: "2026-06-27" });
  assert.deepEqual([i.overdue, i.daysOverdue, i.owed], [true, 7, { amount: 12.5, currency: "USD" }]);
});

test("the compiled tier's commands are carried over with the same Odoo calls", async () => {
  const g = stubGateway([], { __apis: {
    odoo: { partnerMessagePost: [91], partnerActivitySchedule: [92], calendarEventCreate: [93], leadActivitySchedule: { held: true }, leadWrite: true },
    kg: { neighbors: [{ id: "n", label: "OdooLead", hops: 1 }] },
  } });
  const c = instance(OdooCustomer, { id: "42" }, g);
  assert.equal(await c.addNote("called them"), 91);
  assert.equal(await c.scheduleFollowUp({ summary: "Chase", due: "2026-12-01", kind: "call" }), 92);
  assert.equal(await c.bookCall({ title: "QBR", start: "2026-12-02T10:00:00" }), 93);
  assert.deepEqual((await c.neighbors({ hops: 2 }))[0].label, "OdooLead");
  const d = instance(OdooLead, { id: "7" }, g);
  assert.deepEqual(await d.scheduleFollowUp({ summary: "x", due: "2026-12-01" }), { held: true });
  assert.equal(await d.update({ probability: 50 }), true);
  await assert.rejects(() => d.update({}), /at least one field/);
  await assert.rejects(() => c.scheduleFollowUp({ summary: "x", due: "soon" }), /due must be/);
  assert.deepEqual(g.sent.map((s) => s.api), ["odoo.partnerMessagePost", "odoo.partnerActivitySchedule", "odoo.calendarEventCreate", "kg.neighbors", "odoo.leadActivitySchedule", "odoo.leadWrite"]);
  assert.deepEqual(g.sent[0].args, { ids: [42], body: "called them", message_type: "comment", subtype_xmlid: "mail.mt_note" });
  assert.deepEqual(g.sent[2].args.vals_list[0], { name: "QBR", start: "2026-12-02 10:00:00", stop: "2026-12-02 10:30:00", partner_ids: [[6, 0, [42]]] });
  assert.deepEqual(g.sent[2].args.context, { no_mail_to_attendees: true });
  assert.deepEqual(g.sent[3].args, { id: "42", hops: 2 });
});
