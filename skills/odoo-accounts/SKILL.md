---
name: odoo-accounts
description: Answer account-manager questions about one company or one deal in the CRM — is the company paying, what do we have riding on it, has anyone picked it up, who is its parent or subsidiaries, is a deal slipping, are we selling to a customer who has not paid — by finding the Odoo company or deal, then calling methods on it. Also to leave a note, schedule a follow-up, book a call or change a deal.
---

# Odoo accounts — find the company or deal, then ask it

Every per-company and per-deal question is a method. Do two things, in one `code_mode` script.

## 1. Find it, exactly

```js
const q = async (cypher, params) => (await gateway.kg.query({ cypher, params })).rows;
const companies = await q(
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.name = $n RETURN c",
  { n: "Initech Ltd" });          // OdooCustomers: c.id, c.name, c.archived, and their methods
const deals = await q(
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.type = 'opportunity' AND l.title = $t RETURN l",
  { t: "Initech renewal" });      // OdooLeads (deals): l.id, l.title, l.status, and their methods
```

- The name is matched **exactly**, capitals and all. A name that differs by a legal suffix, a prefix or a code ("Initech", "Initech Inc") is a **different company**: never call its methods, or report its figures, as the one asked about.
- No rows: this query compares capitals, spaces and punctuation too, so the company may be there under another spelling. Run `view_run` `OdooFindCompany` with `{ name, similar: true }` before saying anything. A name in `similarCompany` that differs only in those: ask the person whether they mean it. None: say that no company has that name.
- No deal with that title: the same holds. List the company's deals (below), or say that no deal has exactly that title.
- Only part of the name known: `view_run` `OdooFindCompany` with `{ name, similar: true }`. Similar names come in `similarCompany`, with no id and no figures. Ask the person which they meant, then use that name.
- More than one row: companies can share a name, and deals a title. Say which (by `id`) you mean.
- By id: `WHERE c.id = '42'`, quoted.
- A deal known only by its company: `view_run` `OdooCompanyDeals` with `{ company }` lists them, each with its `leadId`.

## 2. Call its methods

| Question | Call | Answer |
|---|---|---|
| "Is X paying? in arrears? since when?" | `await c.standing()` | good / in-arrears, how much per currency, `since` |
| "What do we have riding on X?" | `await c.exposure()` | `owed`, `openPipeline`, `weightedPipeline` per currency, counts |
| "Has anybody picked X up? any follow-ups?" | `await c.attention()` | `pickedUp`, the follow-ups still to do on the company and its deals, overdue ones |
| "Who is X's parent? its subsidiaries?" | `await c.group()` | `parent` (null at the top) and direct `subsidiaries`, archived ones marked |
| "Is deal D slipping?" | `await l.isSlipping()` | `slipping`, `daysPastExpectedClose`, stage and days in stage |
| "Are we selling to a customer who hasn't paid?" | `await l.customerStanding()` | the deal's customer's standing; refused when the deal has no customer. A deal filed on a person gives that person's standing: find their company (`c.commercialPartnerId`) and ask it too |
| "D's weighted value?" | read `l.amount`, `l.probability` and `l.currency` | no method: amount × probability, a fraction 0 to 1 |
| "Is invoice N overdue?" | find `(b:OdooBook {scope:'all'})-[:HAS_ANY_INVOICE]->(i:OdooInvoice) WHERE i.name = $n`, then `await i.isOverdue()` | `overdue`, `daysOverdue`, `owed`, `reason`; never overdue unless it is still owed to us |

Pass `{ asOf: "YYYY-MM-DD" }` to judge as of a day; the default is today. Only the day changes: what is owed, stages and follow-ups are always as they are now, so a past day does not say how things stood then.

## 3. Write to it

| To | Call | Asks the owner? |
|---|---|---|
| leave an internal note, plain text | `await c.addNote("…")` | no |
| schedule a to-do or a call to make | `await c.scheduleFollowUp({ summary, due: "YYYY-MM-DD", note?, kind?: "call" })`, or on `l` | no |
| book a call with the customer | `await c.bookCall({ title, start, minutes?, description?, sendInvitation? })`; `start` like `2027-01-20T15:00:00+10:00`, UTC without an offset | every time |
| change a deal | `await l.update({ probability: 65 })`; also `name`, `stage_id`, `expected_revenue`, `date_deadline`, `user_id`, `priority` | every time |

- A note or a follow-up goes out at once, and again on every call: call once. A follow-up takes no assignee: if it is meant for someone, say that a person has to assign it in Odoo.
- Read `sent` in the answer. `sent: false` with `status: "pending"` means the owner has been asked and **nothing has gone out**: say it is waiting for their approval, never that it is booked or changed. Don't reword it and call again: that asks a second time, and both could be sent. The same call again is safe: it says `approved` (sent once, when they approved it; this call sent nothing), `rejected` (`note` says why), `unknown` (look in Odoo) or, for a deal, `unchanged` (it holds these values already). If it asks again after the owner approved, that request failed and nothing was sent: check that `ODOO_API_KEY` is set under Settings → Keys.
- `update` takes `probability` as a percent (65), while `l.probability` is a fraction (0.65). Its answer's `was` is what the fields held: tell the person.
- `sendInvitation: true` has Odoo email the customer, once the owner approves. Give it only when the person asked for an invitation.
- An answer with `requested` instead of `sent` means the call itself is held for the owner, a note included, and this call did nothing. `pending`: it waits. `approved`: it was done when they approved it, not now. `unknown`, for a booking or an update: what it asks for may still wait for the owner.
- When a call fails, the error gives no reason. Nothing was sent if an argument was wrong (no text, a day that isn't `YYYY-MM-DD`, a `start` in another form, `probability` between 0 and 1, or under 100 in a stage that means won, an assignee for a follow-up), Odoo has no such record, or `ODOO_API_KEY` isn't set under Settings → Keys. A note or follow-up may still have gone out: look in Odoo.

## Rules

- Money stays per currency. Read figures from the methods; do not recompute.
- A method that cannot read everything it needs is refused, and the refusal may not say why: a record that isn't there, a source that failed, or more than 511 invoices or deals. Say that it could not be answered; `OdooAccountSnapshot` gives one company's totals whatever their number.
- If the company does its invoicing outside Odoo, nothing is owed here and every standing is good. Say so rather than call the customer paid up.
- Questions across the whole CRM (pipeline totals, rankings) are the realm's views (`view_run`).
