import { describe, it, expect, vi } from "vitest";
import { OdooLead } from "../wasm/handlers";
import { entityForTest } from "./realm-types";

/** What another deal says of a stage or a salesperson: the name, and whether that deal is won. */
const others: Record<string, object> = { stage_id2: { name: "Qualified", status: "open" }, stage_id4: { name: "Signed", status: "won" }, user_id7: { name: "Ann Rep", status: "won" } };
/** A deal as the realm's query gives it. */
const now = { customer_id: 42, customer: "Wayne Corp", status: "open", currency: "USD", name: "Wayne - Renewal", stage_id: 3, stage: "Proposition", expected_revenue: 1000, probability: 25, date_deadline: "2026-06-20", user_id: 6, owner: "Mia Rep", priority: "1" };
const bare = { customer_id: null, customer: null, status: "lost", currency: "USD", name: "Bare", stage_id: null, stage: null, expected_revenue: 0, probability: 0, date_deadline: null, user_id: null, owner: null, priority: null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lead(odoorecords: Record<string, (args: any) => any>, rows: object[] = [now]) {
  return entityForTest(OdooLead, { id: "4054", title: "Named by the caller" }, { odoorecords, odooasked: odoorecords, realm: { query: async ({ cypher, params }: { cypher: string; params: { id: unknown } }) => {
    const by = /WHERE l\.(stage_id|user_id) = /.exec(cypher)?.[1];
    return { rows: by ? [others[by + params.id]].filter(Boolean) : rows };
  } } });
}

const pending = { held: true, request: "req_1", requested: "req_1", status: "pending", note: "it is pending" };

describe("OdooLead", () => {
  it("refuses an assignee on a follow-up", async () => {
    await expect(lead({}).scheduleFollowUp({ summary: "x", due: "2026-10-18", assigneeUserId: 9 } as never)).rejects.toThrow(/cannot be assigned here/);
  });

  it("schedules a follow-up on the deal", async () => {
    const leadActivitySchedule = vi.fn(async () => [12]);
    expect(await lead({ leadActivitySchedule }).scheduleFollowUp({ summary: "Send the revised quote", due: "2026-10-18" }))
      .toEqual({ sent: true, status: "sent", request: null, note: null, id: 12 });
    expect(leadActivitySchedule).toHaveBeenCalledWith({
      body: { ids: [4054], summary: "Send the revised quote", date_deadline: "2026-10-18", act_type_xmlid: "mail.mail_activity_data_todo" },
    });
  });

  it("changes the named fields and nothing else, and shows the owner whose deal it is, what they held and what they will hold", async () => {
    const leadWrite = vi.fn(async () => pending);
    expect(await lead({ leadWrite }).update({ probability: 20, stage_id: 2 }))
      .toEqual({ sent: false, status: "pending", request: "req_1", note: "it is pending", was: "probability 25, stage Proposition (3)" });
    expect(leadWrite).toHaveBeenCalledExactlyOnceWith({
      body: { ids: [4054], vals: { probability: 20, stage_id: 2 }, context: {
        deal: "Wayne - Renewal (open)", customer: "Wayne Corp", becomes: "probability 20, stage Qualified (2)", was: "probability 25, stage Proposition (3)",
      } },
    });
  });

  it("says that a deal has no customer, that one could not be read, and that a stage's name is not known", async () => {
    const shown = async (row: object) => {
      const leadWrite = vi.fn(async (_: { body: { context: object } }) => pending);
      await lead({ leadWrite }, [row]).update({ stage_id: 99 });
      return leadWrite.mock.calls[0][0].body.context;
    };
    expect(await shown(bare)).toEqual({ deal: "Bare (lost)", customer: "none", becomes: "stage of unknown name, as no deal has it (99)", was: "stage none" });
    expect(await shown({ ...now, customer: null })).toMatchObject({ customer: "(42)" });
  });

  it("says when the new stage means won, which moves more than the stage, and not of a salesperson with won deals", async () => {
    const leadWrite = vi.fn(async (_: { body: { context: object } }) => pending);
    await lead({ leadWrite }).update({ stage_id: 4, user_id: 7 });
    expect(leadWrite.mock.calls[0][0].body.context).toMatchObject({ becomes: "stage Signed (4), which means won, salesperson Ann Rep (7)" });
  });

  // Odoo writes 100 over it with a stage that means won, and refuses it for a deal in one.
  it("asks nobody for a probability a won deal cannot have", async () => {
    const leadWrite = vi.fn(async () => pending);
    const won = { ...now, status: "won", stage_id: 4, stage: "Signed", probability: 100 };
    await expect(lead({ leadWrite }).update({ stage_id: 4, probability: 20 })).rejects.toThrow(/means won.*100/);
    await expect(lead({ leadWrite }, [won]).update({ probability: 20 })).rejects.toThrow(/means won.*100/);
    await expect(lead({ leadWrite }, [won]).update({ probability: 0, stage_id: 4 })).rejects.toThrow(/means won.*100/);
    expect(leadWrite).not.toHaveBeenCalled();
    await lead({ leadWrite }, [won]).update({ stage_id: 2, probability: 20 });
    await lead({ leadWrite }).update({ stage_id: 4, probability: 100 });
    await lead({ leadWrite }, [won]).update({ priority: "2" });
    expect(leadWrite).toHaveBeenCalledTimes(3);
  });

  it("makes one request of one change, whatever the order of its fields", async () => {
    const leadWrite = vi.fn(async (_: object) => pending);
    await lead({ leadWrite }).update({ priority: "2", probability: 20 });
    await lead({ leadWrite }).update({ probability: 20, priority: "2" });
    expect(JSON.stringify(leadWrite.mock.calls[0])).toBe(JSON.stringify(leadWrite.mock.calls[1]));
  });

  it("asks again when the deal has changed back since the same change was approved", async () => {
    const answers = [{ ...pending, status: "approved" }, { ...pending, status: "approved", request: "req_2" }, { ...pending, request: "req_3" }];
    const leadWrite = vi.fn(async (_: { body: { context: { was: string } } }) => answers.shift());
    expect(await lead({ leadWrite }).update({ probability: 20 })).toMatchObject({ sent: false, status: "pending", request: "req_3", was: "probability 25" });
    expect(leadWrite.mock.calls.map(([{ body }]) => body.context.was)).toEqual(["probability 25", "probability 25 (again, since request req_1)", "probability 25 (again, since request req_2)"]);
  });

  it("keeps a title from passing for another field", async () => {
    const { was } = await lead({ leadWrite: async () => pending }, [{ ...now, name: 'Order"\npriority 3' }]).update({ name: "New", priority: "2" });
    expect(was).toBe('name "Order\\"\\npriority 3", priority 1');
  });

  it("says what every field held, and that it held nothing", async () => {
    const every = { name: "New", stage_id: 2, expected_revenue: 5.5, probability: 65, date_deadline: "2027-03-31", user_id: 7, priority: "3" } as const;
    const { was } = await lead({ leadWrite: async () => pending }).update(every);
    expect(was).toBe('closing on 2026-06-20, expected revenue 1000 USD, name "Wayne - Renewal", priority 1, probability 25, stage Proposition (3), salesperson Mia Rep (6)');
    const before = await lead({ leadWrite: async () => pending }, [bare]).update(every);
    expect(before.was).toBe('closing on no day, expected revenue 0 USD, name "Bare", priority none, probability 0, stage none, salesperson none');
  });

  it("asks nobody when the deal holds all the values already", async () => {
    const leadWrite = vi.fn(async () => pending);
    const same = { name: "Wayne - Renewal", stage_id: 3, expected_revenue: 1000, probability: 25, date_deadline: "2026-06-20", user_id: 6, priority: "1" } as const;
    expect(await lead({ leadWrite }).update(same)).toMatchObject({ sent: false, status: "unchanged", request: null });
    expect(leadWrite).not.toHaveBeenCalled();
    await lead({ leadWrite }).update({ ...same, priority: "2" });
    await lead({ leadWrite }, [bare]).update({ priority: "0" });
    await lead({ leadWrite }, [{ ...bare, probability: null }]).update({ probability: 0 });
    expect(leadWrite).toHaveBeenCalledTimes(3);
  });

  it("sends nothing it could not say the old value of, or that Odoo would take for something else", async () => {
    const l = lead({});
    await expect(l.update({})).rejects.toThrow(/at least one field/);
    await expect(l.update({ probability: undefined })).rejects.toThrow(/at least one field/);
    await expect(l.update({ active: false } as never)).rejects.toThrow(/cannot change 'active'/);
    await expect(l.update({ toString: 1 } as never)).rejects.toThrow(/cannot change 'toString'/);
    // A deal's own probability is a fraction, and Odoo's is a percent.
    await expect(l.update({ probability: 0.65 })).rejects.toThrow(/65, not 0.65/);
    await expect(l.update({ probability: 101 })).rejects.toThrow(/0 to 100/);
    await expect(l.update({ stage_id: "Won" as never })).rejects.toThrow(/a stage's id/);
    await expect(l.update({ date_deadline: "2027-02-30" })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(l.update({ priority: 3 as never })).rejects.toThrow(/priority takes/);
    await expect(lead({}, []).update({ probability: 20 })).rejects.toThrow(/4054\) is not in Odoo, so nothing was sent/);
  });
});
