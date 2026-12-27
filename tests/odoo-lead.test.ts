import { describe, it, expect, vi } from "vitest";
import { OdooLead } from "../wasm/handlers";
import { entityForTest } from "./realm-types";

/** A deal as the realm's query gives it. */
const now = { name: "Wayne - Renewal", stage_id: 3, stage: "Proposition", expected_revenue: 1000, probability: 25, date_deadline: "2026-06-20", user_id: 6, owner: "Mia Rep", priority: "1" };
const bare = { name: "Bare", stage_id: null, stage: null, expected_revenue: 0, probability: 0, date_deadline: null, user_id: null, owner: null, priority: null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lead(odoorecords: Record<string, (args: any) => any>, rows: object[] = [now]) {
  return entityForTest(OdooLead, { id: "4054", title: "Named by the caller" }, { odoorecords, odooasked: odoorecords, realm: { query: async () => ({ rows }) } });
}

const pending = { held: true, request: "req_1", requested: "req_1", status: "pending", note: "it is pending" };

describe("OdooLead", () => {
  it("schedules a follow-up on the deal", async () => {
    const leadActivitySchedule = vi.fn(async () => [12]);
    expect(await lead({ leadActivitySchedule }).scheduleFollowUp({ summary: "Send the revised quote", due: "2026-10-18" }))
      .toEqual({ sent: true, status: "sent", request: null, note: null, id: 12 });
    expect(leadActivitySchedule).toHaveBeenCalledWith({
      body: { ids: [4054], summary: "Send the revised quote", date_deadline: "2026-10-18", act_type_xmlid: "mail.mail_activity_data_todo" },
    });
  });

  it("changes the named fields and nothing else, and shows the owner which deal and what they held", async () => {
    const leadWrite = vi.fn(async () => pending);
    expect(await lead({ leadWrite }).update({ probability: 20, stage_id: 4 }))
      .toEqual({ sent: false, status: "pending", request: "req_1", note: "it is pending", was: "probability 25, stage Proposition (3)" });
    expect(leadWrite).toHaveBeenCalledExactlyOnceWith({
      body: { ids: [4054], vals: { probability: 20, stage_id: 4 }, context: { deal: "Wayne - Renewal", was: "probability 25, stage Proposition (3)" } },
    });
  });

  it("says what every field held, and that it held nothing", async () => {
    const every = { name: "New", stage_id: 4, expected_revenue: 5.5, probability: 65, date_deadline: "2027-03-31", user_id: 7, priority: "3" } as const;
    const { was } = await lead({ leadWrite: async () => pending }).update(every);
    expect(was).toBe("name Wayne - Renewal, stage Proposition (3), expected revenue 1000, probability 25, closing on 2026-06-20, salesperson Mia Rep (6), priority 1");
    const before = await lead({ leadWrite: async () => pending }, [bare]).update(every);
    expect(before.was).toBe("name Bare, stage none, expected revenue 0, probability 0, closing on no day, salesperson none, priority none");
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
