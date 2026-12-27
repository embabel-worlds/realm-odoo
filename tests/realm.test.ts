/**
 * Holds the realm's declarations to each other: realm.ts to realm.yml, the methods to the types they
 * belong to, the API lists to the API, and the writes to what they say they change. The host reads each
 * of these from a different file, so a change made in one alone would only show in an installed realm.
 */
/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import realm from "../realm";
import * as handlers from "../wasm/handlers";
import spec from "../apis/odoo-json2.json";
import realmYaml from "../realm.yml?raw";
import apis from "../apis/apis.yml?raw";
import types from "../types/odoo.yml?raw";
import producers from "../producers/odoo.yml?raw";
import views from "../views/odoo.yml?raw";
import skill from "../skills/odoo-accounts/SKILL.md?raw";
import handlersSource from "../wasm/handlers.ts?raw";
import commandsSource from "../wasm/commands.ts?raw";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const operations: Record<string, Json> = Object.fromEntries(
  Object.values(spec.paths as Record<string, Record<string, Json>>).flatMap((path) => Object.values(path)).map((o) => [o.operationId, o]),
);
const writes = Object.keys(operations).filter((id) => operations[id]["x-embabel-effect"]);
/** Every method in the source, and whether `@Reads()` stands before it. */
const methods = [...(commandsSource + handlersSource).matchAll(/^( {2}@Reads\(\)\n)? {2}async (\w+)\(/gm)].map(([, reads, name]) => [name, Boolean(reads)]);
const declaredTypes: Json[] = parse(types);

describe("realm.ts", () => {
  // Beside a realm.ts the host reads none of this from realm.yml.
  it("says what realm.yml says", () => {
    expect(realm).toEqual(parse(realmYaml));
  });

  it("puts each class on a type types/odoo.yml declares", () => {
    expect(Object.keys(handlers).sort()).toEqual(["OdooCustomer", "OdooInvoice", "OdooLead"]);
    expect(declaredTypes.map((type) => type.name)).toEqual(expect.arrayContaining(Object.keys(handlers)));
  });
});

describe("the methods", () => {
  it("are these, and the ones that only read are declared so", () => {
    expect(methods).toEqual([
      ["neighbors", true], ["addNote", false], ["scheduleFollowUp", false], ["bookCall", false], ["scheduleFollowUp", false], ["update", false],
      ["standing", true], ["exposure", true], ["attention", true], ["group", true], ["isSlipping", true], ["customerStanding", true], ["isOverdue", true],
    ]);
    const on = (type: Json, names: string[]) => names.forEach((name) => expect(typeof type.prototype[name]).toBe("function"));
    on(handlers.OdooCustomer, ["neighbors", "addNote", "scheduleFollowUp", "bookCall", "standing", "exposure", "attention", "group"]);
    on(handlers.OdooLead, ["neighbors", "scheduleFollowUp", "update", "isSlipping", "customerStanding"]);
    on(handlers.OdooInvoice, ["isOverdue"]);
  });

  it("call operations apis/odoo-json2.json defines, as do the producers, and no producer writes", () => {
    const called = [...commandsSource.matchAll(/odoo\(this\.gateway\)\.(\w+)\(/g)].map(([, id]) => id);
    const read = parse(producers).flatMap((producer: Json) => [producer.operation, ...(producer.aggregates ?? []).map((a: Json) => a.operation)]);
    expect(called.sort()).toEqual([...writes].sort());
    expect(Object.keys(operations)).toEqual(expect.arrayContaining(read));
    // A producer over an operation that writes would be refused under @Reads().
    for (const id of read) expect(writes).not.toContain(id);
  });

  it("walk edges and read properties the types declare", () => {
    const edges = new Set(declaredTypes.flatMap((type) => (type.virtualJoins ?? []).map((join: Json) => join.relationship)));
    const walked = [...(handlersSource + skill).matchAll(/-\[:(\w+)\]->/g)].map(([, relationship]) => relationship);
    expect(walked.length).toBeGreaterThan(0);
    for (const relationship of walked) expect(edges).toContain(relationship);
    const letters: Record<string, string> = { c: "OdooCustomer", p: "OdooCustomer", s: "OdooCustomer", l: "OdooLead", i: "OdooInvoice", a: "OdooActivity", m: "OdooMessage" };
    const statements = handlersSource.split("\n").filter((line) => !/^\s*\*|=>/.test(line)).join("\n");
    const properties = [...statements.matchAll(/\b([cpsliam])\.(\w+) (?:AS|=|IN|>)/g)];
    expect(properties.length).toBeGreaterThan(20);
    for (const [, letter, property] of properties) {
      expect(Object.keys(declaredTypes.find((type) => type.name === letters[letter]).properties), `${letters[letter]}.${property}`).toContain(property);
    }
  });

  it("mean by owed what the views mean", () => {
    const owed = "i.move_type = 'out_invoice' AND i.state = 'posted' AND i.amount_residual > 0";
    expect(handlersSource).toContain(owed);
    expect(views).toContain(owed);
  });
});

describe("apis/apis.yml", () => {
  // JSON-2 is POST throughout, and a POST not listed counts as a write: the host then refuses a
  // @Reads() method whose producer calls it. An operation in neither list is not offered at all.
  it("lists every operation, and as a read only the searches the @Reads() methods use", () => {
    const [entry] = parse(apis);
    expect([...entry["operation-ids"]].sort()).toEqual(
      ["activitySearchRead", "invoicesSearchRead", "leadsSearchRead", "messagesSearchRead", "partnersSearchRead"]);
    expect(entry["write-operation-ids"]).toEqual(expect.arrayContaining(writes));
    expect([...entry["operation-ids"], ...entry["write-operation-ids"]].sort()).toEqual(Object.keys(operations).sort());
  });
});

describe("apis/odoo-json2.json", () => {
  it("says what each write changes, and that a meeting may email people", () => {
    expect(Object.fromEntries(writes.map((id) => [id, operations[id]["x-embabel-effect"]]))).toEqual({
      partnerMessagePost: {
        writes: "an internal note in the customer's history",
        attribution: "body",
        reversible: "yes: delete the note in Odoo",
        idempotencyKey: ["ids", "body"],
      },
      calendarEventCreate: {
        writes: "a calendar event, and invitations to its attendees",
        reversible: "partly: the event can be deleted, an invitation already sent cannot",
        idempotencyKey: ["vals_list.name", "vals_list.start", "vals_list.partner_ids"],
        sensitive: "invitations go to its attendees",
      },
      leadWrite: {
        writes: "fields of an existing opportunity, overwriting what was there",
        reversible: "only by writing the previous values back, which Odoo does not keep for every field",
        idempotencyKey: ["ids", "vals"],
      },
      partnerActivitySchedule: {
        writes: "a scheduled activity on a customer",
        attribution: "note",
        reversible: "yes: mark it done or cancel it",
        idempotencyKey: ["ids", "summary", "date_deadline"],
      },
      leadActivitySchedule: {
        writes: "a scheduled activity on a lead or opportunity",
        attribution: "note",
        reversible: "yes: mark it done or cancel it",
        idempotencyKey: ["ids", "summary", "date_deadline"],
      },
    });
  });
});
