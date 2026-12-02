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
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_COMPANY]->(c:OdooCustomer) WHERE c.name = $n RETURN c",
  { n: "Initech" });            // an OdooCustomer, by its EXACT name: c.id, c.name, and its methods
const [{ l }] = await q(
  "MATCH (b:OdooBook {scope:'all'})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE toLower(l.title) CONTAINS toLower($t) RETURN l LIMIT 5",
  { t: "renewal" });            // an OdooLead (a deal): l.id, l.title, and its methods
```

The company is named **exactly** as Odoo holds it. A name that differs by a legal suffix, a prefix
or a code is a **different company**: never call its methods, or report its figures, as the one
asked about, or add them to its own. Only part of the name known, or no row: `view_run`
`OdooFindCompany` with `{ name }` lists candidates (names and ids, no figures), the exact match
first, flagged `exactName`, then the nearest names. When an exact record exists, answer for it
alone; a near name goes in a separate sentence, never in the figure. No exact match: say it is not
in the CRM, and name the near matches as different companies.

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

One company's deals one row each — by stage, status, salesperson, or a window of close days — are
the `OdooCompanyDeals` view (`{ company, status, since, until }`, the exact name or id), never a
whole-book view such as `OdooWins` or `OdooOpenPipeline` filtered by a name.

## Rules

- Money stays per currency. Read figures from the methods; do not recompute.
- Questions across the whole CRM (pipeline totals, rankings) are the realm's views (`view_run`).
