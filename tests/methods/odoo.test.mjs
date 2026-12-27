import { test } from "node:test";
import assert from "node:assert/strict";
import { OdooCustomer, OdooInvoice, OdooLead } from "../../wasm/handlers.ts";
import { instance, shape, stubGateway } from "./gateway.mjs";

const OWN = new Set(["OdooBook", "OdooCustomer", "OdooLead", "OdooInvoice", "OdooOrder", "OdooContact", "OdooMessage", "OdooMeeting", "OdooActivity"]);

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
  { id: "1", customerId: "42", foundId: "42", number: "INV/1", currency: "USD", owed: 100, dueOn: "2026-06-01" },
  { id: "2", customerId: "42", foundId: "42", number: "INV/2", currency: "USD", owed: 20.5, dueOn: "2026-07-30" },
  { id: "3", customerId: "42", foundId: "42", number: "INV/3", currency: "EUR", owed: 70, dueOn: "2026-05-01" },
], warnings: [] };

test("a partner with an invoice past due is in arrears, per currency, since the oldest due date", async () => {
  const g = stubGateway([["HAS_ANY_INVOICE", UNPAID]]);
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
  const g = stubGateway([["HAS_ANY_INVOICE", { rows: [{ id: "9", number: "X", currency: "USD", owed: 5, dueOn: "2026-06-27" }] }]]);
  const s = await instance(OdooCustomer, { id: "42" }, g).standing({ asOf: "2026-06-27" });
  assert.deepEqual([s.standing, s.since, s.arrears, s.outstanding], ["good", null, [], [{ amount: 5, currency: "USD" }]]);
});

test("a read the engine reports incomplete is refused, and a full cap is refused", async () => {
  const partial = stubGateway([["HAS_ANY_INVOICE", { rows: [], warnings: ["PARTIAL_RESULT: 1 of 2 key(s) were not fetched"] }]]);
  await assert.rejects(() => instance(OdooCustomer, { id: "42" }, partial).standing(), /could not be read in full/);
  const full = stubGateway([["HAS_ANY_INVOICE", { rows: Array.from({ length: 512 }, () => ({ id: "1", owed: 1 })) }]]);
  await assert.rejects(() => instance(OdooCustomer, { id: "42" }, full).standing(), /more than 511/);
  await assert.rejects(() => instance(OdooCustomer, {}, full).standing(), /not an Odoo record/);
});

test("exposure keeps owed and open pipeline per currency, weighted by probability", async () => {
  const g = stubGateway([
    ["HAS_ANY_INVOICE", { rows: [{ id: "1", currency: "USD", owed: 10 }, { id: "2", currency: "EUR", owed: 5 }] }],
    ["HAS_OPPORTUNITY", { rows: [{ id: "1", currency: "USD", amount: 1000, probability: 0.25 }, { id: "2", currency: "USD", amount: 100, probability: 0.5 }] }],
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
  const none = stubGateway([["a.res_model = 'res.partner'", { rows: [] }], ["RETURN l.id AS id", { rows: [{ id: null }] }]]);
  const n = await instance(OdooCustomer, { id: "42" }, none).attention();
  assert.deepEqual([n.pickedUp, n.next], [false, null]);
  assert.equal(none.sent.length, 2);
  // The door holds done activities too, so every read of it says which it means.
  for (const { cypher } of g.sent.filter((s) => s.cypher.includes("HAS_ACTIVITY"))) assert.match(cypher, /a\.archived = false/);
  assertOwnReads(g);
});

test("group reads the parent one hop up and the direct subsidiaries one hop down", async () => {
  const g = stubGateway([
    ["SUBSIDIARY_OF", { rows: [{ companyId: "42", company: "Acme", active: true, parentId: null }] }],
    ["HAS_SUBSIDIARY]", { rows: [{ id: "43", name: "Acme UK", relationship: "customer", active: true }, { id: "44", name: "Acme US", active: false }] }],
  ]);
  const r = await instance(OdooCustomer, { id: "42" }, g).group();
  assert.equal(r.parent, null);
  assert.deepEqual(r.subsidiaries.map((s) => [s.id, s.name, s.relationship, s.archived]), [["43", "Acme UK", "customer", false], ["44", "Acme US", null, true]]);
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
  // closeOn is the day a decided deal was decided, so it is not the day it was expected to close.
  assert.match(g.sent[0].cypher, /l\.date_deadline AS closeOn/);
  // The thread holds what Odoo logged itself too, and a stage change is not a note.
  assert.match(g.sent[0].cypher, /m\.writtenBy = 'person'/);
  await assert.rejects(() => instance(OdooLead, { id: "7" }, stubGateway([["HAS_MESSAGE", { rows: [] }]])).isSlipping(), /deal 7 is not in Odoo/);
});

test("a deal's customer standing comes through the deal's customer", async () => {
  const g = stubGateway([["LEAD_OF", UNPAID]]);
  const s = await instance(OdooLead, { id: "7" }, g).customerStanding({ asOf: "2026-06-27" });
  assert.equal(s.standing, "in-arrears");
  assertOwnReads(g);
});

test("a deal whose customer is missing or was not found has no standing, not a good one", async () => {
  const ask = (rows) => instance(OdooLead, { id: "7" }, stubGateway([["LEAD_OF", { rows }]])).customerStanding({ asOf: "2026-06-27" });
  await assert.rejects(() => ask([{ customerId: null, foundId: null, id: null }]), /deal 7 has no customer/);
  await assert.rejects(() => ask([{ customerId: "99", foundId: null, id: null }]), /partner 99, could not be read/);
  await assert.rejects(() => ask([]), /deal 7 is not in Odoo/);
  assert.equal((await ask([{ customerId: "42", foundId: "42", id: null }])).standing, "good");
});

test("a company whose parent was not found is refused, not shown as the top of its group", async () => {
  const g = stubGateway([["SUBSIDIARY_OF", { rows: [{ companyId: "3", company: "Orphan", filedUnder: 999, parentId: null }] }], ["HAS_SUBSIDIARY]", { rows: [] }]]);
  await assert.rejects(() => instance(OdooCustomer, { id: "3" }, g).group(), /Orphan's parent, company 999, could not be read/);
});

test("a partner with nothing linked has nothing, and one that is not in Odoo is refused", async () => {
  const ask = (method, rows, warnings = []) => instance(OdooCustomer, { id: "42" }, stubGateway([["HAS_ACTIVITY", { rows: [] }], ["MATCH", { rows, warnings }]]))[method]();
  const nothing = [{ id: null }];
  assert.deepEqual([(await ask("standing", nothing)).standing, (await ask("standing", nothing)).outstanding, (await ask("standing", nothing)).unpaidInvoices], ["good", [], 0]);
  assert.deepEqual(await ask("exposure", nothing), { owed: [], unpaidInvoices: 0, openPipeline: [], weightedPipeline: [], openDeals: 0 });
  assert.equal((await ask("attention", nothing)).pickedUp, false);
  const notice = ["PARTIAL_RESULT: NOT_FOUND — producer 'partnersAll' (anchor): no such partner"];
  for (const method of ["standing", "exposure", "attention"]) {
    await assert.rejects(() => ask(method, [], notice), /partner 42 is not in Odoo/, method);
    await assert.rejects(() => ask(method, nothing, notice), /could not be read in full/, method);
  }
});

test("each statement says which records it means, since the doors leave nothing out", async () => {
  const g = stubGateway([["MATCH", { rows: [{ id: null }] }]]);
  await instance(OdooCustomer, { id: "42" }, g).exposure();
  assert.match(g.sent[0].cypher, /i\.move_type = 'out_invoice' AND i\.state = 'posted' AND i\.amount_residual > 0/);
  assert.match(g.sent[1].cypher, /l\.type = 'opportunity' AND l\.won_status = 'pending' AND l\.active = true/);
});

test("money keeps its cents, rounded once it is added", async () => {
  const g = stubGateway([
    ["HAS_ANY_INVOICE", { rows: [{ id: "1", currency: "EUR", owed: 0.1 }, { id: "2", currency: "EUR", owed: 0.2 }, { id: "3", currency: "USD", owed: 0.3 }] }],
    ["HAS_OPPORTUNITY", { rows: [1, 2, 3].map((id) => ({ id, currency: "EUR", amount: 0.33, probability: 0.1 })) }],
  ]);
  const e = await instance(OdooCustomer, { id: "42" }, g).exposure();
  assert.deepEqual(e.owed, [{ amount: 0.3, currency: "EUR" }, { amount: 0.3, currency: "USD" }]);
  assert.deepEqual(e.weightedPipeline, [{ amount: 0.099, currency: "EUR" }]);
});

test("a currency keeps its own places: three for dinars, none for yen", async () => {
  const g = stubGateway([["HAS_ANY_INVOICE", { rows: [
    { id: "1", number: "A", currency: "KWD", owed: 1.234, dueOn: "2026-06-01" }, { id: "2", number: "B", currency: "KWD", owed: 2.001, dueOn: "2026-06-01" },
    { id: "3", number: "C", currency: "JPY", owed: 1500, dueOn: "2026-06-01" }, { id: "4", number: "D", currency: "USD", owed: 20.1, dueOn: "2026-06-01" },
  ] }]]);
  const s = await instance(OdooCustomer, { id: "42" }, g).standing({ asOf: "2026-06-27" });
  assert.deepEqual(s.arrears, [{ amount: 1500, currency: "JPY" }, { amount: 20.1, currency: "USD" }, { amount: 3.235, currency: "KWD" }]);
  assert.match(s.reasons[0], /1500 JPY and 20\.10 USD and 3\.235 KWD/);
  const i = { name: "A", amount_residual: 1.234, currency: "KWD", invoice_date_due: "2026-06-01", move_type: "out_invoice", state: "posted" };
  assert.deepEqual((await instance(OdooInvoice, i, g).isOverdue({ asOf: "2026-06-27" })).owed, { amount: 1.234, currency: "KWD" });
});

test("an amount, probability or status that was not read is refused, never counted as nothing", async () => {
  const deal = { id: "7", currency: "USD", amount: 10, probability: 0.5 };
  const invoice = { id: "1", number: "INV/1", currency: "USD", owed: null, dueOn: "2026-06-01", customerId: "42", foundId: "42" };
  const ask = (Cls, method, invoices, deals) => instance(Cls, { id: "42" }, stubGateway([["HAS_OPPORTUNITY", { rows: deals }], ["MATCH", { rows: invoices }]]))[method]();
  await assert.rejects(() => ask(OdooCustomer, "standing", [invoice], []), /no amount owed on invoice INV\/1 was read/);
  await assert.rejects(() => ask(OdooCustomer, "exposure", [invoice], [deal]), /no amount owed on invoice INV\/1 was read/);
  await assert.rejects(() => ask(OdooLead, "customerStanding", [invoice], []), /no amount owed on invoice INV\/1 was read/);
  await assert.rejects(() => ask(OdooCustomer, "exposure", [{ id: null }], [{ ...deal, amount: null }]), /no expected revenue on deal 7 was read/);
  await assert.rejects(() => ask(OdooCustomer, "exposure", [{ id: null }], [{ ...deal, probability: null }]), /no probability on deal 7 was read/);
  await assert.rejects(() => ask(OdooLead, "isSlipping", [{ title: "T", status: null }], []), /no status was read/);
});

test("a date, flag, status or currency that was not read, or is not one we know, is refused, never read as no", async () => {
  const customer = (method, answers) => instance(OdooCustomer, { id: "42" }, stubGateway(answers))[method]({ asOf: "2026-06-27" });
  const invoice = { id: "1", number: "INV/1", currency: "USD", owed: 5, dueOn: "2026-06-01" };
  for (const dueOn of [null, "soon"]) await assert.rejects(() => customer("standing", [["MATCH", { rows: [{ ...invoice, dueOn }] }]]), /no due date on invoice INV\/1 was read/);
  await assert.rejects(() => customer("standing", [["MATCH", { rows: [{ ...invoice, currency: null }] }]]), /no currency was read for invoice INV\/1/);
  await assert.rejects(() => customer("exposure", [["HAS_OPPORTUNITY", { rows: [{ id: "7", amount: 1, probability: 0.5 }] }], ["MATCH", { rows: [{ id: null }] }]]), /no currency was read for deal 7/);
  await assert.rejects(() => customer("attention", [["a.res_model = 'res.partner'", { rows: [{ id: "5", title: "Call" }] }], ["MATCH", { rows: [{ id: null }] }]]), /no due date on activity 5 was read/);
  const head = { companyId: "42", company: "Acme", active: true };
  const group = (up, down) => customer("group", [["SUBSIDIARY_OF", { rows: [up] }], ["HAS_SUBSIDIARY]", { rows: down }]]);
  await assert.rejects(() => group({ ...head, active: null }, []), /whether Acme is archived was not read/);
  await assert.rejects(() => group({ ...head, parentId: "1", parent: "Top" }, []), /whether Top is archived was not read/);
  await assert.rejects(() => group(head, [{ id: "43", name: "Acme UK" }]), /whether Acme UK is archived was not read/);
  const deal = (row) => instance(OdooLead, { id: "7" }, stubGateway([["MATCH", { rows: [row] }]])).isSlipping({ asOf: "2026-06-27" });
  await assert.rejects(() => deal({ status: "paused", closeOn: "2026-06-01" }), /no status was read/);
  await assert.rejects(() => deal({ status: "open", closeOn: "soon" }), /no close date on deal 7 was read/);
  assert.equal((await deal({ status: "open", closeOn: null })).slipping, false);
  const owedToUs = { name: "INV/1", amount_residual: 5, currency: "USD", invoice_date_due: "2026-06-01", move_type: "out_invoice", state: "posted" };
  const one = (over) => instance(OdooInvoice, { ...owedToUs, ...over }, stubGateway([])).isOverdue({ asOf: "2026-06-27" });
  await assert.rejects(() => one({ invoice_date_due: null }), /no due date on INV\/1 was read/);
  await assert.rejects(() => one({ currency: null }), /no currency was read for INV\/1/);
  for (const over of [{ state: "held" }, { move_type: "loan" }]) await assert.rejects(() => one(over), /is not one this method knows/);
});

test("a decided or archived deal never slips, an open one not on its day, and what was not read stays unknown", async () => {
  const ask = (row) => instance(OdooLead, { id: "7" }, stubGateway([["MATCH", { rows: [row] }]])).isSlipping({ asOf: "2026-06-27" });
  for (const status of ["won", "lost", "archived"]) {
    const s = await ask({ status, closeOn: "2026-01-01" });
    assert.deepEqual([s.slipping, s.daysPastExpectedClose, s.expectedCloseOn, s.stage, s.daysInStage, s.daysSinceLastNote], [false, 0, "2026-01-01", null, null, null], status);
  }
  assert.equal((await ask({ status: "open", closeOn: "2026-06-27" })).slipping, false);
  assert.equal((await ask({ status: "open", closeOn: "2026-06-26" })).slipping, true);
});

test("group says which company is archived, and names the parent", async () => {
  const up = { companyId: "42", company: "Acme", active: false, filedUnder: "1", parentId: "1", parent: "Top", parentActive: false };
  const ask = (over) => instance(OdooCustomer, { id: "42" }, stubGateway([["SUBSIDIARY_OF", { rows: [{ ...up, ...over }] }], ["HAS_SUBSIDIARY]", { rows: [] }]])).group();
  const r = await ask({});
  assert.deepEqual([r.company, r.parent], [{ id: "42", name: "Acme", website: null, archived: true }, { id: "1", name: "Top", archived: true }]);
  const live = await ask({ active: true, parentActive: true });
  assert.deepEqual([live.company.archived, live.parent.archived], [false, false]);
});

test("a follow-up due on asOf is not overdue, and one without a title still counts", async () => {
  const g = stubGateway([["a.res_model = 'res.partner'", { rows: [{ id: "5", dueOn: "2026-06-27" }] }], ["RETURN l.id AS id", { rows: [{ id: null }] }]]);
  const a = await instance(OdooCustomer, { id: "42" }, g).attention({ asOf: "2026-06-27" });
  assert.deepEqual([a.openFollowUps, a.overdueFollowUps, a.next.title], [1, 0, null]);
});

test("the pipeline is weighted within each currency, and invoices and deals are counted apart", async () => {
  const g = stubGateway([
    ["HAS_ANY_INVOICE", { rows: [{ id: "1", currency: "USD", owed: 10 }] }],
    ["HAS_OPPORTUNITY", { rows: [{ id: "1", currency: "USD", amount: 1000, probability: 0.25 }, { id: "2", currency: "EUR", amount: 100, probability: 0.5 }] }],
  ]);
  const e = await instance(OdooCustomer, { id: "42" }, g).exposure();
  assert.deepEqual(e.weightedPipeline, [{ amount: 250, currency: "USD" }, { amount: 50, currency: "EUR" }]);
  assert.deepEqual([e.unpaidInvoices, e.openDeals], [1, 2]);
});

test("no answer from a read that failed or was cut short", async () => {
  const methods = [...["standing", "exposure", "attention", "group"].map((m) => [OdooCustomer, m]), ...["isSlipping", "customerStanding"].map((m) => [OdooLead, m])];
  const row = { id: "1", customerId: "1", foundId: "1", companyId: "1", active: true };
  for (const [Cls, method] of methods) {
    const ask = (answer, self = { id: "42" }) => instance(Cls, self, stubGateway([["MATCH", answer]]))[method]();
    for (const warning of ["PRODUCER_ERROR: Odoo answered 500", "PARTIAL_RESULT: 20 pages were read", "COMPUTE_FAILED: currency on 1 record", "FILTER_REJECTED: state", "UNLINKED_CHILDREN: 1 entry has no id",
      "REDUCTION_FAILED: max", "FIELDS_WITHHELD: amount_residual", "PROPERTY_NOT_STORED: amount_residual", "COMPARED_PROPERTY_ABSENT: i.amount_residual",
      "AMBIGUOUS_LABEL: nothing was fetched", "STALE_COPY: read last week", "RESTRICTED_AT_SOURCE: one company", "PARTIAL_RESULT: NOT_FOUND — producer 'activitiesAll' (activitySearchRead): HTTP 404", "SOMETHING_NEW: said by a later engine"]) {
      for (const rows of [[row], []]) await assert.rejects(() => ask({ rows, warnings: [warning] }), /could not be read in full/, method);
    }
    await assert.rejects(() => ask({ warnings: [] }), /could not be read/, method);
    if (method !== "isSlipping") await assert.rejects(() => ask({ rows: Array.from({ length: 512 }, () => row) }), /more than 511 records/, method);
    await assert.rejects(() => ask({ rows: [row] }, {}), /not an Odoo record/, method);
  }
});

test("asOf is a day, and today's when left out", async () => {
  const i = (args) => instance(OdooInvoice, { name: "INV/1", amount_residual: 1, currency: "USD", invoice_date_due: "2026-06-20", move_type: "out_invoice", state: "posted" }, stubGateway([])).isOverdue(args);
  assert.equal((await i()).asOf, new Date().toISOString().slice(0, 10));
  assert.equal((await i({})).asOf, new Date().toISOString().slice(0, 10));
  for (const asOf of ["last week", "2026-06-31", "2026-13-01", "2026-06-00"]) await assert.rejects(() => i({ asOf }), /asOf must be a day/, asOf);
  assert.equal((await i({ asOf: "2028-02-29" })).asOf, "2028-02-29");
});

test("a cost note beside a whole read does not refuse the answer", async () => {
  const rows = [{ id: "1", number: "INV/1", currency: "USD", owed: 5, dueOn: "2026-06-01" }];
  for (const note of ["FILTERED_IN_GRAPH: a filter ran in the graph", "AGGREGATE_NOT_PUSHED: folded in the graph", "EMPTY_NOT_KEPT: asked again next time", "These rows span 2 different `currency` values (USD, EUR)."]) {
    const s = await instance(OdooCustomer, { id: "42" }, stubGateway([["HAS_ANY_INVOICE", { rows, warnings: [note] }]])).standing({ asOf: "2026-06-27" });
    assert.equal(s.standing, "in-arrears", note);
  }
});

test("only a posted customer invoice with something left to pay is owed to us", async () => {
  const owed = { name: "INV/1", amount_residual: 12.5, currency: "USD", invoice_date_due: "2026-06-20", move_type: "out_invoice", state: "posted" };
  const ask = (over) => instance(OdooInvoice, { ...owed, ...over }, stubGateway([])).isOverdue({ asOf: "2026-06-27" });
  for (const [over, reason] of [[{ move_type: "out_refund" }, /not a customer invoice/], [{ move_type: "in_invoice" }, /not a customer invoice/], [{ state: "draft" }, /not posted/], [{ state: "cancel" }, /not posted/], [{ amount_residual: 0 }, /fully paid/]]) {
    const i = await ask(over);
    assert.deepEqual([i.overdue, i.daysOverdue, i.owed.amount], [false, 0, 0], JSON.stringify(over));
    assert.match(i.reason, reason);
  }
  assert.equal((await ask({ invoice_date_due: "2026-06-27" })).overdue, false);
  assert.equal((await ask({ invoice_date_due: null, state: "draft" })).overdue, false);
  for (const field of ["move_type", "state", "amount_residual"]) await assert.rejects(() => ask({ [field]: undefined }), /returns the whole invoice/, field);
});

test("an invoice nothing is owed on is answered without the fields that cannot change that", async () => {
  const ask = (self) => instance(OdooInvoice, { name: "INV/1", ...self }, stubGateway([])).isOverdue({ asOf: "2026-06-27" });
  for (const [self, reason] of [
    [{ move_type: "out_refund", state: "posted" }, /not a customer invoice \(out_refund\)/], [{ move_type: "in_invoice" }, /not a customer invoice \(in_invoice\)/],
    ...["entry", "in_refund", "out_receipt", "in_receipt"].map((move_type) => [{ move_type, state: "posted" }, /not a customer invoice/]),
    [{ move_type: "out_invoice", state: "draft" }, /not posted \(draft\)/], [{ state: "cancel", amount_residual: 5 }, /not posted \(cancel\)/],
  ]) {
    const i = await ask(self);
    assert.deepEqual([i.overdue, i.daysOverdue, i.owed.amount], [false, 0, 0], JSON.stringify(self));
    assert.match(i.reason, reason);
  }
  // Paid or not, what it is has to be known first.
  await assert.rejects(() => ask({ move_type: "out_invoice", amount_residual: 0 }), /returns the whole invoice/);
  await assert.rejects(() => ask({ move_type: "loan", state: "posted", amount_residual: 0 }), /is not one this method knows/);
});

test("an invoice is overdue once its due date is before asOf", async () => {
  const i = await instance(OdooInvoice, { name: "INV/1", amount_residual: 12.5, currency: "USD", invoice_date_due: "2026-06-20", move_type: "out_invoice", state: "posted" }, stubGateway([])).isOverdue({ asOf: "2026-06-27" });
  assert.deepEqual([i.overdue, i.daysOverdue, i.owed], [true, 7, { amount: 12.5, currency: "USD" }]);
});

test("the commands run as the host builds them, and call the APIs realm.ts declares for them", async () => {
  const g = stubGateway([["HAS_PARTNER", { rows: [{ name: "Acme Corp", email: "ap@acme.example" }] }], ["HAS_ANY_LEAD", { rows: [{ name: "Renewal", probability: 25 }] }]], { __apis: {
    odoorecords: { partnerMessagePost: [91], partnerActivitySchedule: [92], leadActivitySchedule: [94] },
    odooasked: { calendarEventCreate: { held: true, request: "req_1", status: "pending", note: "waits" }, leadWrite: true },
    kg: { neighbors: [{ id: "n", label: "OdooLead", hops: 1 }] },
  } });
  const c = instance(OdooCustomer, { id: "42" }, g);
  assert.equal((await c.addNote("called them")).id, 91);
  assert.equal((await c.scheduleFollowUp({ summary: "Chase", due: "2026-12-01", kind: "call" })).id, 92);
  assert.equal((await c.bookCall({ title: "QBR", start: "2026-12-02T10:00:00" })).sent, false);
  assert.deepEqual((await c.neighbors({ hops: 2 }))[0].label, "OdooLead");
  const d = instance(OdooLead, { id: "7" }, g);
  assert.equal((await d.scheduleFollowUp({ summary: "x", due: "2026-12-01" })).id, 94);
  assert.equal((await d.update({ probability: 50 })).sent, true);
  assert.deepEqual(g.sent.filter((s) => s.api).map((s) => s.api), ["odoorecords.partnerMessagePost", "odoorecords.partnerActivitySchedule", "odooasked.calendarEventCreate", "kg.neighbors", "odoorecords.leadActivitySchedule", "odooasked.leadWrite"]);
  assert.deepEqual(g.sent[0].args, { body: { ids: [42], body: "called them", message_type: "comment", subtype_xmlid: "mail.mt_note" } });
  assert.deepEqual(g.sent.find((s) => s.api === "kg.neighbors").args, { id: "42", hops: 2 });
  assertOwnReads(g);
  assert.deepEqual(g.sent.filter((s) => s.cypher).map((s) => s.params), [{ id: "42" }, { id: "7" }]);
});

/*
 * What the host's describer reads: a method carrying `@Reads()` is dispatched with writes refused and
 * leaves a tracked entity current; one without it may write, and its entity is read again after it.
 * So every method that only reads must carry it, and a command that writes must never.
 */
test("the methods that only read are declared so, and the commands that write are not", async () => {
  const { readFileSync } = await import("node:fs");
  const source = ["handlers.ts", "commands.ts"].map((f) => readFileSync(new URL(`../../wasm/${f}`, import.meta.url), "utf8")).join("\n");
  const declared = (name) => (source.match(new RegExp(`@Reads\\(\\)\\s*\\n\\s*async ${name}\\(`, "g")) ?? []).length;
  const all = (name) => (source.match(new RegExp(`async ${name}\\(`, "g")) ?? []).length;
  for (const name of ["standing", "exposure", "attention", "group", "isSlipping", "customerStanding", "isOverdue", "neighbors"]) {
    assert.ok(all(name) > 0 && declared(name) === all(name), `${name} is declared @Reads() wherever it is defined`);
  }
  for (const name of ["addNote", "scheduleFollowUp", "bookCall", "update"]) assert.equal(declared(name), 0, `${name} writes`);
});
