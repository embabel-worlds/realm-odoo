/*
 * The host checks every handler call against the schemas it reads off the method, input and output,
 * and refuses one that does not match — and refuses outright a schema naming a type JSON Schema does
 * not have. `bookCall`'s optional `sendInvitation` was once published as `{ type: "undefined" }` twice
 * over, so every booking was refused before it reached Odoo, whatever it asked for.
 *
 * contract.json is what the commands accept and answer. Each method runs against a mocked Odoo, and both the
 * call and what it sends back are held to it.
 */
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import * as handlers from "../wasm/handlers";
import { OdooCustomer, OdooLead } from "../wasm/handlers";
import contract from "./contract.json";
import { entityForTest } from "./realm-types";

type Entry = { input: object; output: object };
const entries = Object.entries(contract as Record<string, Entry>).map(([name, e]) => ({ name, ...e }));
const ajv = new Ajv({ allErrors: true });

const entry = (onType: string, name: string): Entry => {
  const e = entries.find((x) => x.name === `${onType}.${name}`);
  if (!e) throw new Error(`contract.json does not have ${onType}.${name}`);
  return e;
};

/** Held to the published schema exactly as the host holds it: through JSON. */
const admitted = (schema: object, value: unknown): string[] => {
  const check = ajv.compile(schema);
  return check(JSON.parse(JSON.stringify(value ?? null))) ? [] : (check.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
};

const types = (schema: unknown): string[] =>
  !schema || typeof schema !== "object" ? []
    : Object.entries(schema).flatMap(([k, v]) => (k === "type" && (typeof v === "string" || Array.isArray(v)) ? [v].flat() : types(v)));

const odoo = {
  partnerMessagePost: async () => [54603],
  partnerActivitySchedule: async () => [7],
  leadActivitySchedule: async () => [8],
  calendarEventCreate: async () => [91],
  leadWrite: async () => true,
};
const gateway = {
  odoorecords: odoo,
  odooasked: odoo,
  // One row that serves as the customer and as the deal.
  realm: { query: async () => ({ rows: [{ name: "Acme Corporation", probability: 25 }] }) },
};
const customer = () => entityForTest(OdooCustomer, { id: "12114", name: "Acme Corporation" }, gateway);
const lead = () => entityForTest(OdooLead, { id: "301", name: "Renewal" }, gateway);

describe("the published schemas", () => {
  it("are of methods these classes still have", () => {
    for (const { name } of entries) {
      const [type, method] = name.split(".");
      expect(typeof (handlers as unknown as Record<string, { prototype: Record<string, unknown> }>)[type].prototype[method], name).toBe("function");
    }
  });

  it("use only JSON Schema types", () => {
    const allowed = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);
    for (const e of entries) {
      expect(types(e.input).filter((t) => !allowed.has(t)), `${e.name} input`).toEqual([]);
      expect(types(e.output).filter((t) => !allowed.has(t)), `${e.name} output`).toEqual([]);
    }
  });

  it("compile, every one", () => {
    for (const e of entries) {
      expect(() => ajv.compile(e.input), `${e.name} input`).not.toThrow();
      expect(() => ajv.compile(e.output), `${e.name} output`).not.toThrow();
    }
  });
});

/*
 * A namespace two installed realms both contribute is withdrawn from both, every function in it,
 * so a name another realm could also choose ("customer", "lead") takes this realm's methods away
 * whenever that realm is installed beside it. The namespace is the class's name in lower case.
 */
describe("the namespaces", () => {
  it("are this realm's own", () => {
    expect([...new Set(Object.keys(handlers).map((name) => name.toLowerCase()))].sort()).toEqual(["odoocustomer", "odooinvoice", "odoolead"]);
  });
});

describe("each method's call and reply, against its own schema", () => {
  it.each([
    ["OdooCustomer", "addNote", "Payment failed twice", () => customer().addNote("Payment failed twice")],
    ["OdooCustomer", "scheduleFollowUp", { summary: "Call about renewal", due: "2026-10-16", kind: "call" },
      () => customer().scheduleFollowUp({ summary: "Call about renewal", due: "2026-10-16", kind: "call" })],
    ["OdooCustomer", "bookCall", { title: "Escalation", start: "2026-10-20T10:00:00Z", sendInvitation: true },
      () => customer().bookCall({ title: "Escalation", start: "2026-10-20T10:00:00Z", sendInvitation: true })],
    ["OdooCustomer", "bookCall", { title: "Renewal call", start: "2026-10-20T15:00:00", sendInvitation: false },
      () => customer().bookCall({ title: "Renewal call", start: "2026-10-20T15:00:00", sendInvitation: false })],
    ["OdooLead", "scheduleFollowUp", { summary: "Chase", due: "2026-10-15" },
      () => lead().scheduleFollowUp({ summary: "Chase", due: "2026-10-15" })],
    ["OdooLead", "update", { probability: 60 }, () => lead().update({ probability: 60 })],
  ] as const)("%s.%s", async (onType, name, args, call) => {
    const e = entry(onType, name);
    expect(admitted(e.input, args), "input").toEqual([]);
    expect(admitted(e.output, await call()), "output").toEqual([]);
  });
});
