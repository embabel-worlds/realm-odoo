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
import reads from "../apis/odoo-json2.json";
import asked from "../apis/odoo-asked.json";
import writes from "../apis/odoo-writes.json";
import realmYaml from "../realm.yml?raw";
import apis from "../apis/apis.yml?raw";
import types from "../types/odoo.yml?raw";
import producers from "../producers/odoo.yml?raw";
import views from "../views/odoo.yml?raw";
import skill from "../skills/odoo-accounts/SKILL.md?raw";
import handlersSource from "../wasm/handlers.ts?raw";
import commandsSource from "../wasm/commands.ts?raw";
import readSource from "../wasm/read.ts?raw";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const operationsOf = (spec: Json): Record<string, Json> => Object.fromEntries(
  Object.values(spec.paths as Record<string, Record<string, Json>>).flatMap((path) => Object.values(path)).map((o) => [o.operationId, o]),
);
const operations = { ...operationsOf(writes), ...operationsOf(asked) };
const [entry] = parse(apis);
const effectOf = (id: string) => operations[id]["x-embabel-effect"];
const declaringAnEffect = () => Object.keys(operations).filter(effectOf);
const bodyOf = (id: string) => operations[id].requestBody.content["application/json"].schema;
/** Every method in the source, and whether `@Reads()` stands before it. */
const methods = [...(commandsSource + handlersSource).matchAll(/^( {2}@Reads\(\)\n)? {2}async (\w+)\(/gm)].map(([, reads, name]) => [name, Boolean(reads)]);
const declaredTypes: Json[] = parse(types);

describe("realm.ts", () => {
  // Beside a realm.ts the host reads none of this from realm.yml.
  it("says what realm.yml says, and beside it only the APIs and their credential", () => {
    const { apis: _, credentials: __, ...metadata } = realm;
    expect(metadata).toEqual(parse(realmYaml));
  });

  it("puts each class on a type types/odoo.yml declares", () => {
    expect(Object.keys(handlers).sort()).toEqual(["OdooCustomer", "OdooInvoice", "OdooLead"]);
    expect(declaredTypes.map((type) => type.name)).toEqual(expect.arrayContaining(Object.keys(handlers)));
  });

  it("declares the writes under a name that is not the realm's own, which its methods could not call", () => {
    expect(realm.apis).toEqual({
      odoorecords: {
        url: "apis/odoo-writes.json", type: entry.type, auth: entry.auth, tokenEnv: entry["token-env"], operationIds: ["odooHealth"],
        writeOperationIds: ["partnerMessagePost", "partnerActivitySchedule", "leadActivitySchedule"],
      },
      odooasked: {
        url: "apis/odoo-asked.json", type: entry.type, auth: entry.auth, credential: entry["token-env"], operationIds: ["odooIsUp"],
        writeOperationIds: ["calendarEventCreate", "leadWrite"],
      },
    });
    expect(Object.keys(realm.credentials)).toEqual([realm.apis.odooasked.credential]);
    expect(Object.keys(realm.apis)).not.toContain(realm.name);
    for (const [api, document] of [[realm.apis.odoorecords, writes], [realm.apis.odooasked, asked]] as const) {
      expect([...api.operationIds, ...api.writeOperationIds].sort()).toEqual(Object.keys(operationsOf(document)).sort());
    }
  });

  // With a tokenEnv Worlds offers an operation for direct calls too, and then no method fills in the words the owner reads.
  it("keeps what the owner is asked about to the methods, by naming a credential and no tokenEnv", () => {
    expect(realm.apis.odooasked).not.toHaveProperty("tokenEnv");
    expect(parse(apis).map((listed: Json) => listed.url)).toEqual(["odoo-json2.json"]);
    for (const [id, operation] of Object.entries(operations)) if (operation["x-embabel-effect"]?.approval) expect(realm.apis.odooasked.writeOperationIds).toContain(id);
  });
});

describe("the methods", () => {
  // The host joins the files of wasm/ into one, and refuses to install a realm where two declare the same name.
  it("share no top-level name between their files", () => {
    const names = [handlersSource, commandsSource, readSource].flatMap((source) => [...source.matchAll(/^(?:export )?(?:async )?(?:const|let|function|class|interface|type) (\w+)/gm)].map(([, name]) => name));
    expect(names.length).toBeGreaterThan(40);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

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

  it("call the operations realm.ts declares, under its name", () => {
    const called = (by: string) => [...commandsSource.matchAll(new RegExp(`${by}\\(this\\.gateway\\)\\.(\\w+)\\(`, "g"))].map(([, id]) => id).sort();
    expect(called("odoo")).toEqual([...realm.apis.odoorecords.writeOperationIds].sort());
    expect(called("asked")).toEqual([...realm.apis.odooasked.writeOperationIds].sort());
    expect(commandsSource).toMatch(/const odoo = .*\)\.odoorecords;\nconst asked = .*\)\.odooasked;/);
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

describe("the three API documents", () => {
  // An operation in two would leave the host unable to tell which one a producer means, and it refuses the @Reads() methods.
  it("share no operation, and the producers call only those of apis/odoo-json2.json, none of which writes", () => {
    const read = operationsOf(reads);
    const produced = parse(producers).flatMap((producer: Json) => [producer.operation, ...(producer.aggregates ?? []).map((a: Json) => a.operation)]);
    const all = [reads, writes, asked].flatMap((document) => Object.keys(operationsOf(document)));
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
    expect(Object.keys(read)).toEqual(expect.arrayContaining(produced));
    expect(Object.values(read).filter((o) => o["x-embabel-effect"])).toEqual([]);
  });

  it("name the same Odoo", () => {
    for (const document of [writes, asked]) {
      expect(document.servers).toEqual(reads.servers);
      expect(document.components.securitySchemes).toEqual(reads.components.securitySchemes);
    }
  });
});

describe("apis/apis.yml", () => {
  // JSON-2 is POST throughout, and a POST not listed counts as a write: the host then refuses a
  // @Reads() method whose producer calls it. An operation in neither list is not offered at all.
  it("lists every operation, and as a read only the searches the @Reads() methods use", () => {
    expect([...entry["operation-ids"]].sort()).toEqual(
      ["activitySearchRead", "invoicesSearchRead", "leadsSearchRead", "messagesSearchRead", "partnersSearchRead"]);
    expect([...entry["operation-ids"], ...entry["write-operation-ids"]].sort()).toEqual(Object.keys(operationsOf(reads)).sort());
  });
});

describe("the operations that write", () => {
  // The owner's decision (#39): changing a deal and booking a meeting ask; notes and follow-ups do not.
  it("asks the owner every time before changing a deal or booking a meeting, and only then", () => {
    expect(declaringAnEffect().filter((id) => effectOf(id).approval === "always" || effectOf(id).confirm).sort()).toEqual(["calendarEventCreate", "leadWrite"]);
  });

  // What the host refuses in a document its methods' operations come from; one refusal stops the reads too.
  it("is in the form the host lets a method call", () => {
    const profile = (schema: Json, at: string): void => {
      expect(["type", "description", "properties", "required", "items", "enum"], at).toEqual(expect.arrayContaining(Object.keys(schema)));
      expect(["object", "array", "string", "integer", "number", "boolean"], at).toContain(schema.type);
      if (schema.type === "object") expect(Object.keys(schema.properties), at).toEqual(expect.arrayContaining(schema.required ?? []));
      if (schema.type === "array") profile(schema.items, `${at}[]`);
      for (const [name, property] of Object.entries(schema.properties ?? {})) profile(property, `${at}.${name}`);
    };
    for (const id of declaringAnEffect()) {
      expect(Object.keys(operations[id].requestBody)).toEqual(["content"]);
      profile(bodyOf(id), id);
    }
    // A read there is a GET, and JSON-2 has none.
    expect((writes.paths as Json)["/web/health"].get.operationId).toBe("odooHealth");
    expect((asked.paths as Json)["/web/health"].get.operationId).toBe("odooIsUp");
  });

  // Odoo's own fields are ids, which tell the owner nothing.
  it("requires the words the owner is shown, and says that Odoo ignores them", () => {
    const words = { calendarEventCreate: ["invites", "customer", "when"], leadWrite: ["deal", "customer", "becomes", "was"] };
    for (const [id, names] of Object.entries(words)) {
      expect(bodyOf(id).required).toContain("context");
      const { properties, required } = bodyOf(id).properties.context;
      expect(required).toEqual(Object.keys(properties));
      for (const name of names) expect(properties[name].description).toMatch(/for whoever approves.* Odoo ignores it\.$/);
    }
  });

  // Odoo's own switch stops only Odoo's email. A synced Google calendar invites the attendees too, unless told not to.
  it("requires both switches that keep a meeting from being emailed to the customer", () => {
    const { properties, required } = bodyOf("calendarEventCreate").properties.context;
    expect(required).toEqual(expect.arrayContaining(["no_mail_to_attendees", "send_updates"]));
    for (const name of ["no_mail_to_attendees", "send_updates"]) expect(properties[name].type).toBe("boolean");
  });

  it("lets a deal be changed only in the fields update() can say the old value of", () => {
    const [, table] = /const CHANGES.* = \{\n([\s\S]*?)\n\};/.exec(commandsSource) ?? [];
    expect([...table.matchAll(/^ {2}(\w+): \{/gm)].map(([, field]) => field)).toEqual(Object.keys(bodyOf("leadWrite").properties.vals.properties));
  });

  // These don't ask. Odoo emails whoever a follow-up is assigned to, a customer's portal login included, and a note of
  // the subtype mail.mt_comment to a customer who follows, so the operations take neither.
  it("lets nobody be told of a note or a follow-up without the owner being asked", () => {
    expect(Object.keys(bodyOf("partnerMessagePost").properties)).toEqual(["ids", "body", "message_type"]);
    for (const id of ["partnerActivitySchedule", "leadActivitySchedule"]) {
      expect(Object.keys(bodyOf(id).properties)).toEqual(["ids", "summary", "note", "date_deadline", "act_type_xmlid"]);
    }
  });

  it("says what each write changes, and that a meeting may email people", () => {
    const on = (name: string) => ({ system: "Odoo", subject: { name, key: "ids" } });
    const followUp = { attribution: "note", reversible: "yes: mark it done or cancel it", idempotencyKey: ["ids", "summary", "date_deadline"] };
    expect(Object.fromEntries(declaringAnEffect().map((id) => [id, effectOf(id)]))).toEqual({
      partnerMessagePost: {
        ...on("customer"), writes: "add an internal note to a customer's history",
        attribution: "body", reversible: "yes: delete the note in Odoo", idempotencyKey: ["ids", "body"],
      },
      partnerActivitySchedule: { ...on("customer"), writes: "schedule a follow-up on a customer", ...followUp },
      leadActivitySchedule: { ...on("deal"), writes: "schedule a follow-up on a deal", ...followUp },
      calendarEventCreate: {
        approval: "always", system: "Odoo", writes: "book a meeting",
        reversible: "partly: the event can be deleted, an invitation already sent cannot",
        idempotencyKey: ["vals_list.name", "vals_list.start", "vals_list.partner_ids"],
        sensitive: "the attendees are emailed an invitation unless invites says nobody; an Outlook calendar synced with Odoo invites them either way",
      },
      leadWrite: {
        approval: "always", ...on("deal"), writes: "overwrite fields on a deal",
        reversible: "only by writing the previous values back, which Odoo does not keep for every field", idempotencyKey: ["ids", "vals"],
      },
    });
  });
});
