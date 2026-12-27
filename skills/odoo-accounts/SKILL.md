---
name: odoo-accounts
description: Answer account-manager questions about one company or one deal in the CRM — is the company paying, what do we have riding on it, has anyone picked it up, who is its parent or subsidiaries, is a deal slipping, are we selling to a customer who has not paid — by finding the Odoo company or deal, then calling methods on it.
---

# Odoo accounts — find the company or deal, then ask it

Every per-company and per-deal question is a method. Do two things, in one `code_mode` script.

## 1. Find it, exactly

```js
const q = async (cypher, params) => (await gateway.kg.query({ cypher, params })).rows;
const [{ c }] = await q(
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_COMPANY]->(c:OdooCustomer) WHERE toLower(c.name) CONTAINS toLower($n) RETURN c LIMIT 5",
  { n: "initech" });            // an OdooCustomer: c.id, c.name, and its methods
const [{ l }] = await q(
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE toLower(l.title) CONTAINS toLower($t) RETURN l LIMIT 5",
  { t: "renewal" });            // an OdooLead (a deal): l.id, l.title, and its methods
```

More than one row: choose the exact name or say which. No rows: say it is not in the CRM.

## 2. Call its methods

| Question | Call | Answer |
|---|---|---|
| "Is X paying? in arrears? since when?" | `await c.standing()` | good / in-arrears, how much per currency, `since` |
| "What do we have riding on X?" | `await c.exposure()` | `owed`, `openPipeline`, `weightedPipeline` per currency, counts |
| "Has anybody picked X up? any follow-ups?" | `await c.attention()` | follow-ups to do on the company and its deals, overdue ones |
| "Who is X's parent? its subsidiaries?" | `await c.group()` | parent (null at the top) and direct subsidiaries |
| "Is deal D slipping?" | `await l.isSlipping()` | `slipping`, `daysPastExpectedClose`, stage and days in stage |
| "Are we selling to a customer who hasn't paid?" | `await l.customerStanding()` | the deal's customer's standing |
| "D's weighted value?" | `await l.weighted()` | amount × probability beside the amount |

Pass `{ asOf: "YYYY-MM-DD" }` to judge as of a day; the default is today.

## Rules

- Money stays per currency. Read figures from the methods; do not recompute.
- Questions across the whole CRM (pipeline totals, rankings) are the realm's views (`view_run`).
