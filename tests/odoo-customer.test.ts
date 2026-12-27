import { describe, it, expect, vi } from "vitest";
import { OdooCustomer } from "../wasm/handlers";
import { entityForTest } from "./realm-types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function customer(odoorecords: Record<string, (args: any) => any>, id: unknown = "12114", rows: object[] = [{ name: "Acme Corp", email: "ap@acme.example" }]) {
  return entityForTest(OdooCustomer, { id: id as string, name: "Named by the caller" }, { odoorecords, odooasked: odoorecords, realm: { query: async () => ({ rows }) } });
}

/** What the host answers in place of Odoo while a call is held for the owner, and once they decided. */
const held = (status: string, more: object = {}) => ({ held: true, request: "req_1", requested: "req_1", status, note: `it is ${status}`, ...more });
const sent = (id: number | null) => ({ sent: true, status: "sent", request: null, note: null, id });

describe("OdooCustomer", () => {
  it("adds a note, and leaves its subtype to Odoo, which makes it an internal one", async () => {
    const partnerMessagePost = vi.fn(async () => [54603]);
    expect(await customer({ partnerMessagePost }).addNote("Payment failed twice")).toEqual(sent(54603));
    expect(partnerMessagePost).toHaveBeenCalledWith({
      body: { ids: [12114], body: "Payment failed twice", message_type: "comment" },
    });
  });

  it("schedules a follow-up as a to-do unless asked for a call, and assigns it to nobody", async () => {
    const partnerActivitySchedule = vi.fn(async () => [7]);
    const c = customer({ partnerActivitySchedule });
    expect(await c.scheduleFollowUp({ summary: "Chase the June invoice", due: "2026-10-15" })).toEqual(sent(7));
    await c.scheduleFollowUp({ summary: "Call about renewal", due: "2026-10-16", kind: "call", note: "60 days out" });
    expect(partnerActivitySchedule.mock.calls).toEqual([
      [{ body: { ids: [12114], summary: "Chase the June invoice", date_deadline: "2026-10-15", act_type_xmlid: "mail.mail_activity_data_todo" } }],
      [{ body: { ids: [12114], summary: "Call about renewal", date_deadline: "2026-10-16", note: "60 days out", act_type_xmlid: "mail.mail_activity_data_call" } }],
    ]);
  });

  it("refuses an assignee, which it no longer takes, rather than leave the caller believing in one", async () => {
    const partnerActivitySchedule = vi.fn(async () => [7]);
    const c = customer({ partnerActivitySchedule });
    await expect(c.scheduleFollowUp({ summary: "Chase", due: "2026-10-15", assigneeUserId: 9 } as never)).rejects.toThrow(/cannot be assigned here.*nothing was scheduled/);
    expect(partnerActivitySchedule).not.toHaveBeenCalled();
    await c.scheduleFollowUp({ summary: "Chase", due: "2026-10-15", assigneeUserId: null } as never);
    expect(partnerActivitySchedule).toHaveBeenCalledOnce();
  });

  it("books a call in UTC, half an hour by default, and says so and whether the customer is invited", async () => {
    const calendarEventCreate = vi.fn(async () => [91]);
    const c = customer({ calendarEventCreate });
    expect(await c.bookCall({ title: "Renewal call", start: "2026-10-20T15:00:00" })).toEqual(sent(91));
    await c.bookCall({ title: "Escalation", start: "2026-10-20T10:00:00-04:00", minutes: 60, sendInvitation: true });
    expect(calendarEventCreate.mock.calls).toEqual([
      [{ body: { vals_list: [{ name: "Renewal call", start: "2026-10-20 15:00:00", stop: "2026-10-20 15:30:00", partner_ids: [12114] }],
                 context: { invites: "nobody", customer: "Acme Corp <ap@acme.example>", when: "2026-10-20 15:00 UTC, for 30 minutes", no_mail_to_attendees: true, send_updates: false } } }],
      [{ body: { vals_list: [{ name: "Escalation", start: "2026-10-20 14:00:00", stop: "2026-10-20 15:00:00", partner_ids: [12114] }],
                 context: { invites: "the customer", customer: "Acme Corp <ap@acme.example>", when: "2026-10-20 14:00 UTC, for 60 minutes", no_mail_to_attendees: false, send_updates: true } } }],
    ]);
  });

  it("tells whoever approves that a customer has no address to invite", async () => {
    const calendarEventCreate = vi.fn(async (_: { body: { context: object } }) => held("pending"));
    await customer({ calendarEventCreate }, "13", [{ name: "Jane Doe", email: null }]).bookCall({ title: "Hello", start: "2026-10-20T15:00:00Z", sendInvitation: true });
    expect(calendarEventCreate.mock.calls[0][0].body.context).toMatchObject({ invites: "the customer", customer: "Jane Doe (no email address)" });
  });

  it("says a call is waiting for the owner, and what they answered, never that it was booked when it wasn't", async () => {
    const answers = [held("pending"), held("approved", { result: "[91]" }), held("approved", { result: "91" }), held("approved", { result: "[91,92" }), held("approved", { result: null }), held("rejected"), held("unknown")];
    const c = customer({ calendarEventCreate: vi.fn(async () => answers.shift()) });
    const book = () => c.bookCall({ title: "Renewal call", start: "2026-10-20T15:00:00" });
    expect(await book()).toEqual({ sent: false, status: "pending", request: "req_1", note: "it is pending", id: null });
    const rest = [];
    for (let i = 0; i < 6; i++) { const { sent, status, id } = await book(); rest.push([sent, status, id]); }
    expect(rest).toEqual([[true, "approved", 91], [true, "approved", 91], [true, "approved", null], [true, "approved", null], [false, "rejected", null], [false, "unknown", null]]);
  });

  it("sends nothing that says nothing, and no day or time Odoo would misread", async () => {
    const c = customer({});
    await expect(c.addNote("  ")).rejects.toThrow(/a note needs some text/);
    await expect(c.scheduleFollowUp({ summary: "", due: "2026-10-15" })).rejects.toThrow(/summary needs some text/);
    await expect(c.scheduleFollowUp({ summary: "x", due: "15/10/2026" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(c.scheduleFollowUp({ summary: "x", due: "2026-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(c.bookCall({ title: " ", start: "2026-10-20T15:00:00" })).rejects.toThrow(/title needs some text/);
    for (const start of ["soon", "2026-10-20", "10/11/2026 15:00", "2026-10-20T25:00:00"]) await expect(c.bookCall({ title: "x", start }), start).rejects.toThrow(/not a date-time/);
    await expect(c.bookCall({ title: "x", start: "2026-02-30T10:00:00Z" })).rejects.toThrow(/start must be a day/);
    await expect(c.bookCall({ title: "x", start: "2026-10-20T15:00:00", minutes: 0 })).rejects.toThrow(/more than 0/);
  });

  it("will not write against something that is not an Odoo record", async () => {
    await expect(customer({}, "acme.com").addNote("x")).rejects.toThrow(/not an Odoo record id/);
    await expect(customer({}, "4711", []).bookCall({ title: "x", start: "2026-10-20T15:00:00" })).rejects.toThrow(/4711\) is not in Odoo, so nothing was sent/);
  });
});
