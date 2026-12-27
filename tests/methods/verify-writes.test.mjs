import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const DEAL = 'Acme "renewal" — Zürich';

// Another run's records and request, which this one has to leave alone.
const THEIRS = "verify-writes-1";
const OTHERS = { "mail.message": { id: 1, body: `<p>${THEIRS}</p>` }, "mail.activity": { id: 2, summary: THEIRS }, "calendar.event": { id: 3, name: THEIRS } };

/** Odoo and the appliance in one, as far as verify-writes.sh calls them. `spoil` changes one answer, or what is written. */
async function run(spoil = () => undefined) {
  const world = {
    "res.partner": [{ id: 7, customer_rank: 1, is_company: true }], "crm.lead": [{ id: 9, type: "opportunity", name: DEAL }], "mail.mail": [],
    requests: [{ id: "theirs", status: "PENDING", args: JSON.stringify({ title: THEIRS }) }], next: 90,
  };
  for (const [model, row] of Object.entries(OTHERS)) world[model] = [{ ...row }];
  const add = (model, row) => { world[model].push({ id: ++world.next, ...row }); return world.next; };
  const sent = (id) => ({ result: { sent: true, status: "sent", request: null, note: null, id } });
  const ask = (args, send) => {
    const id = `req_${world.requests.length}`;
    world.requests.push({ id, status: "PENDING", args: JSON.stringify(args), send });
    return { result: { sent: false, status: "pending", request: id, note: "waits", id: null } };
  };
  const matches = (row, [field, op, value]) => op === "ilike" ? String(row[field]).includes(value) : op === "=" ? row[field] === value : true;

  const answer = (path, body) => {
    const [, , , model, method] = path.split("/");
    if (path.startsWith("/json/2/")) {
      const rows = world[model];
      const found = rows.filter((row) => (body.domain ?? []).every((clause) => matches(row, clause)));
      if (method === "search_read") return model === "res.partner" || model === "crm.lead" ? found.slice(0, 1) : found;
      if (method === "search") return found.map((row) => row.id);
      if (method === "search_count") return found.length;
      if (method === "unlink") { world[model] = rows.filter((row) => !body.ids.includes(row.id)); return true; }
      if (method === "write") { for (const row of rows) if (body.ids.includes(row.id)) Object.assign(row, body.vals); return true; }
    }
    if (path === "/api/v1/requests") return world.requests;
    if (model === "requests") {
      const request = world.requests.find((one) => one.id === method);
      if (request.status !== "PENDING") return { request: null, refused: "already decided" };
      request.status = body.decision === "approve" ? "APPROVED" : "REJECTED";
      return { request: { ...request, result: body.decision === "approve" ? JSON.stringify(request.send()) : null }, refused: null };
    }
    const id = Number(body.self.id);
    switch (method) {
      case "OdooCustomer_addNote": return sent(add("mail.message", { res_id: id, body: `<p>${body.args}</p>`, message_type: "comment", subtype_id: [2, "Note"] }));
      case "OdooCustomer_scheduleFollowUp": return sent(add("mail.activity", { res_model: "res.partner", res_id: id, summary: body.args.summary, date_deadline: body.args.due }));
      case "OdooLead_scheduleFollowUp": return sent(add("mail.activity", { res_model: "crm.lead", res_id: id, summary: body.args.summary, date_deadline: body.args.due }));
      case "OdooCustomer_bookCall": return ask(body, () => [add("calendar.event", { name: body.args.title, start: body.args.start.replace("T", " "), partner_ids: [id] })]);
      case "OdooLead_update": return ask(body, () => { Object.assign(world["crm.lead"][0], body.args); return true; });
    }
    throw new Error(`no answer for ${path}`);
  };

  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const path = request.url;
    const body = text ? JSON.parse(text) : {};
    const given = answer(path, body);
    response.setHeader("Content-Type", "application/json").end(JSON.stringify(spoil(path, body, world) ?? given));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const at = `http://127.0.0.1:${server.address().port}`;
  const script = spawn("sh", [fileURLToPath(new URL("../verify-writes.sh", import.meta.url))], { env: { ...process.env, ODOO: at, APPLIANCE: at, ODOO_KEY: "k", AUTH: "u:p" } });
  world.stop = () => script.kill("SIGTERM");
  let said = "";
  script.stdout.on("data", (chunk) => { said += chunk; });
  script.stderr.on("data", (chunk) => { said += chunk; });
  const code = await new Promise((done) => script.on("close", done));
  server.close();
  const left = Object.keys(OTHERS).flatMap((model) => world[model]);
  const waiting = world.requests.filter((one) => one.status === "PENDING").map((one) => one.id);
  return { code, said, kept: { left, waiting, deal: world["crm.lead"][0].name } };
}

const clean = { left: Object.values(OTHERS), waiting: ["theirs"], deal: DEAL };
const last = (rows) => rows[rows.length - 1];

test("verify-writes.sh passes when every write is right, and leaves Odoo as it was", async () => {
  const { code, said, kept } = await run();
  assert.doesNotMatch(said, /FAIL/);
  assert.equal(code, 0);
  assert.deepEqual(kept, clean);
});

// Each write done wrong in one way: the check named has to say so.
for (const [call, check, spoiled] of [
  ["OdooCustomer_addNote", "note is internal", (w) => { last(w["mail.message"]).subtype_id = [1, "Discussions"]; }],
  ["OdooCustomer_addNote", "note is on the customer", (w) => { last(w["mail.message"]).res_id = 8; }],
  ["OdooLead_scheduleFollowUp", "activity is on the lead", (w) => { last(w["mail.activity"]).res_model = "res.partner"; }],
  ["OdooCustomer_scheduleFollowUp", "activity is due when asked", (w) => { last(w["mail.activity"]).date_deadline = "2030-01-14"; }],
  ["OdooCustomer_bookCall", "nothing is booked before the owner approves", (w) => { last(w.requests).send(); }],
  ["OdooLead_update", "nothing is changed before the owner approves", (w) => { last(w.requests).send(); }],
  ["req_1/decision", "event starts when asked", (w) => { last(w["calendar.event"]).start = "2030-01-15 05:00:00"; }],
  ["req_1/decision", "customer is an attendee", (w) => { last(w["calendar.event"]).partner_ids = []; }],
  ["req_1/decision", "no invitation was queued", (w) => { w["mail.mail"].push({ id: 1, subject: `Invitation: ${last(w["calendar.event"]).name}` }); }],
  ["req_1/decision", "it is booked once", (w) => { w["calendar.event"].push({ ...last(w["calendar.event"]), id: 500 }); }],
  ["req_2/decision", "deal carries the written value", (w) => { w["crm.lead"][0].name = DEAL; }],
]) {
  test(`verify-writes.sh fails '${check}' when ${call} goes wrong, and undoes it`, async () => {
    const { code, said, kept } = await run((path, _, world) => { if (path.endsWith(call)) spoiled(world); });
    assert.match(said, new RegExp(`FAIL ${check}`));
    assert.equal(code, 1);
    assert.deepEqual(kept, clean);
  });
}

// The write is done, or asked for, and the answer to it is lost.
for (const call of ["OdooCustomer_addNote", "OdooCustomer_scheduleFollowUp", "OdooLead_scheduleFollowUp", "OdooCustomer_bookCall", "req_1/decision", "OdooLead_update", "req_2/decision"]) {
  test(`verify-writes.sh stops when ${call} gives no answer, and leaves nothing behind`, async () => {
    let lost = 0;
    const { code, kept } = await run((path) => (path.endsWith(call) && ++lost ? { error: "gone" } : undefined));
    assert.equal(lost, 1);
    assert.notEqual(code, 0);
    assert.deepEqual(kept, clean);
  });
}

test("verify-writes.sh leaves nothing behind when it is stopped with a change approved", async () => {
  const { code, kept } = await run((path, _, world) => { if (path.endsWith("req_2/decision")) world.stop(); });
  assert.equal(code, 130);
  assert.deepEqual(kept, clean);
});
