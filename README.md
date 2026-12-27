# realm-odoo

Odoo Community, spoken to through its OWN middle tier — the JSON-2 API, never the database —
as an Embabel realm: typed virtual entities over live CRM, sales and invoicing data, curated
views that answer the questions people actually type, a natural-language surface that routes to
those views, an app with per-record links back into Odoo, and a shipped regression battery that
reconciles every figure against the source.

**[What you can ask it](EXAMPLES.md)** — real questions, where each answer comes from, and the
verbatim answers from the demo book.
**[How it works](HOW-IT-WORKS.md)** — the mechanism layer by layer, with the actual queries.

The demo sentence, answered across modules no Odoo screen composes:

> Which customers have an open opportunity — and what do they still owe us?

Odoo's own AI (Enterprise-only, credit-metered) is a read-only, per-module assistant. This
realm answers cross-module with exact figures on the Community edition, every entity linked to
its Odoo record, and ships the tests that prove the numbers.

## What's inside

- `types/` — `OdooLead`, `OdooCustomer`, `OdooInvoice`, `OdooOrder`, plus one DOOR:
  `OdooBook` (identity default `all`, so an
  unpinned `MATCH (b:OdooBook)` self-pins — generators and humans write anchors bare).
  Every relation is declared from what the ORM itself states; nothing is guessed.
- `producers/` — `search_read` through JSON-2, reading only the fields the types use. Every
  filter a question writes on a deal's status, stage, owner, type, priority, amount or dates, on
  a partner's name, website, country, industry or owner, on an invoice's amounts and due date,
  and on chatter, meetings and activities by date, is sent to Odoo as a domain clause — so one
  company by name, or one deal by id, is one call. Keyed doors batch up to 200 keys a call, book
  doors read 1,000 records a page, and a top-N by expected revenue or by amount owed is the
  first page. Conventions that were each learned the hard way, and commented where they live:
  bare many2one ids for joins, `keyType: int` (Odoo matches nothing on string ids, silently),
  a missing many2one as null (Odoo spells it `false`). The `HAS_ANY_…` doors leave nothing out; the
  narrower ones say what they leave out, and no view reads them.
- `views/` — the answer surface: receivables per customer, outstanding invoices, open
  pipeline (probability-filterable), deals per stage and per salesperson for any status (open by
  default; `not_lost`, `all`, `won`, `lost`, `archived`) with their totals, wins and
  losses (date-windowable), customer count, one company's whole position
  (`OdooAccountSnapshot`, its deal figures in `currency`), one company's deals one row each by
  stage, status and window (`OdooCompanyDeals`, by exact name or id — never a book view filtered
  by a name), the candidates for a fragment of a name (`OdooFindCompany`: names and ids only, the
  exact match first and flagged, then the nearest names), and a company's group (`OdooCompanyGroup`: its parent and every
  subsidiary Odoo files under it, over the `SUBSIDIARY_OF` / `HAS_SUBSIDIARY` joins). A company
  is named EXACTLY as Odoo holds it; `OdooCompanyGroupById` takes its id, and
  `OdooCompanyGroupSearch` is the explicit search on part of a name. Aggregation and
  identity-keyed dedupe live HERE, tested once. Every entity column travels with its id, and
  every money column with its currency.
  Cross-realm views join the book to Diffbot firmographics (debtor ownership — "who
  ultimately owns the companies that owe us money") and to live news, gated through the
  Diffbot hop so a fictional customer never attracts a real company's headlines. And two
  views carry the AI layer in-query: `OdooMeetingBriefing` walks meeting → attendees → debt
  → deals → chatter → firmographics → news in one Virtual Cypher statement and
  `synthesize()`s a briefing per meeting; `OdooDealTriage` `classify()`s every open deal
  strategic/standard/at_risk (filterable, so "which deals are at risk" binds it) and reads
  sentiment from each deal's own chatter thread. Exact figures travel beside the labels and
  prose in both.
- `seed/` — a demo book of REAL companies with fictional debts, deals, chatter arcs and
  meetings, created through Odoo's own API; gated, idempotent, removable. `seed/load_book.py`
  also loads a book's manual history when it has one — `crm/notes.csv`, back-dated in their
  authors' names, and `crm/meetings.csv` as calendar events, invitations suppressed.
- `apps/prospect.*` — pipeline × receivables per customer in Odoo's visual idiom, with
  an AI read grounded on each card's rows, an Ask box showing the generated Virtual Cypher,
  and the `<x>Id` linking convention: names jump to cards or open the record in Odoo. The
  intelligence views land here too: meeting briefings above the cards, triage and sentiment
  pills on each open deal — arriving after the figures, never delaying them.
- `realm.ts` — says that the classes in `wasm/` are this realm's types, and carries the realm's name,
  version and description, which must match `realm.yml`. Everything else stays in the folders above.
- `wasm/` — the methods on a customer, a deal and an invoice, in TypeScript. Worlds builds them to
  WebAssembly when the realm is installed, so no built file is kept here. `wasm/METHODS.md` says what
  each answers and why.
- `skills/odoo-accounts/` — tells an agent how to find one company or deal exactly, and which method
  answers which question.
- `skills/odoo-extension/` — teaches a coding agent to extend this realm for a customer's
  custom modules by reading `fields_get` through the realm's own API.
- `tests/` — `questions.yml` (the natural-language battery; money and counts assert
  `matchesView`, reconciling the NL answer against the curated view) and `verify.sh`
  (ground truth from Odoo directly → traversals → views → battery, exact equality, one
  command). Add every question that ever disappoints you; each becomes permanent. `tests/*.test.ts`
  and `tests/methods/` are unit tests of the methods and of the declarations around them:
  `npm test`. They need no Odoo.

## Setup

1. An Odoo 19+ instance with the JSON-2 API (`/json/2/<model>/<method>`). For a demo:
   the official `odoo:19` image + Postgres, database created with demo data.
2. An API key for the connecting user (Settings → Users → API Keys; scope `rpc`).
3. `ODOO_API_KEY` in the appliance's environment. On the Docker appliance, put it in
   `secrets.env` beside the compose file (see `secrets.env.example` there) — the compose
   passes that whole file into the container, so no compose edit is needed.
4. The server URL in `apis/odoo-json2.json` (`servers[0].url`) is the one install-specific
   fact here — point it at your Odoo as the APPLIANCE reaches it
   (`host.docker.internal:8069` for a host-local demo). Odoo's BROWSER address is the
   other, and it is written in two places: `ODOO_BASE` in `apps/prospect.js`, and the
   `sourceUrl` compute on the five partner doors in `producers/odoo.yml`
   (`http://localhost:8069` for the demo). A query's `sourceUrl`, and the
   `CustomerAccount.sourceUrl` filled from it, open the record only if it is right.
5. Install by reference from the appliance's realms mount (`install_realm_from_path`), then
   `realm_refresh` after edits.

## Verify before anyone asks it anything

    ODOO=http://127.0.0.1:8069 ODOO_KEY=<key> \
    APPLIANCE=http://127.0.0.1:4342 AUTH=<user:pass> \
    sh tests/verify.sh

Green means: figures reconcile against Odoo to the cent, every view answers with every
parameter, every filter Odoo is asked to apply narrows what comes back (L2b: one company costs at
most three source calls and its group six, whatever the size of the book, beside a page per 1,000
companies for the names near it, held 15 minutes), and every battery question passes — money ones
equal to their views.

That every view covers what it says, and says what it leaves out, is checked on its own, reading Odoo
only and calling no model:

    ODOO=http://127.0.0.1:8069 ODOO_KEY=<key> \
    APPLIANCE=http://127.0.0.1:4342 AUTH=<user:pass> \
    python3 tests/accuracy/verify_accuracy.py

## Working on what you find

A customer, a deal or an invoice found by a query can be worked on where it is found: the types carry
methods, written in TypeScript in `wasm/`.

| Type | Method | Does |
|---|---|---|
| `OdooCustomer` | `standing({asOf?})` | says whether it is in good standing or in arrears, since when and why, with what it owes per currency |
| | `exposure()` | what it owes and its open pipeline, plain and weighted, per currency |
| | `attention({asOf?})` | whether anybody has picked it up: what is scheduled on it and its deals, and what is overdue |
| | `group()` | its parent company and the companies directly beneath it |
| | `addNote(text)` | an internal note in the customer's history. It is for colleagues, and Odoo doesn't email it to the customer. |
| | `scheduleFollowUp({summary, due, note?, assigneeUserId?, kind?})` | a to-do or a call to make, due on a date |
| | `bookCall({title, start, minutes?, description?, sendInvitation?})` | a meeting with the customer; no invitation unless asked |
| `OdooLead` | `isSlipping({asOf?})` | says whether an open deal is past its expected close date, with its stage and how long it has been quiet |
| | `customerStanding({asOf?})` | the standing of the deal's customer |
| | `scheduleFollowUp(...)` | the same, on a deal |
| | `update(fields)` | overwrites fields on the deal |
| `OdooInvoice` | `isOverdue({asOf?})` | says whether it is still owed to us and past its due date, and by how long |

```js
const { rows } = await gateway.cypher.query({ cypher: `
  MATCH (b:OdooBook)-[:HAS_CUSTOMER]->(c:OdooCustomer) WHERE c.name = $name RETURN c`, params: { name } });
state.set("acme", rows[0].c);                       // bound with its type's methods
const acme = state.get("acme");
await acme.standing();
await acme.attention();
```

Read with `gateway.cypher.query` or `gateway.kg.query`: the rows of both keep their type. To change
a method: edit `wasm/`, run `npm run typecheck` and `npm test`,
then refresh the realm (`realm_refresh`), which builds it again. All but `addNote`,
`scheduleFollowUp`, `bookCall` and `update` only read, and are declared `@Reads()`, so Worlds runs
them with writes refused.

**The four that write don't work yet.** Worlds refuses them before anything is sent, because this realm
doesn't declare Odoo's API in the form Worlds needs before a method may call it. Until it does, call
the write operations themselves, listed below. Each method calls exactly one of them, so what can
change in Odoo is what `apis/odoo-json2.json` declares.

Each class is a gateway namespace named after it in lower case: `odoocustomer`, `odoolead`,
`odooinvoice`. The `Odoo` is not decoration. A namespace that two installed realms both contribute is
withdrawn from both, so a plain `Customer` would lose these methods whenever another realm with one (a
billing realm, say) is installed beside this one. A new class keeps the prefix.

## Honest ledger

- **Verified live**: everything above, against Odoo 19 (2026-08) demo data — including the
  battery, the app's data calls, and the record deep links (`/odoo/<model>/<id>`).
- **Writes, through the API only**: five verbs, each Odoo's own method on the record, so record
  rules, chatter and computed fields stay ORM-enforced; a write around the middle tier would be
  a defect, not a shortcut.
  - `partnerMessagePost`: an internal note on a customer. It never emails the customer.
  - `partnerActivitySchedule` and `leadActivitySchedule`: a to-do on a customer or a deal, due on
    a date and optionally assigned to someone.
  - `calendarEventCreate`: a meeting, such as a call with the customer. Pass
    `context: {no_mail_to_attendees: true}` to book it without sending invitations.
  - `leadWrite`: overwrite fields on an opportunity. It exists so a world can see it and refuse
    it; nothing in this realm needs it.

  Each declares, as `x-embabel-effect` in `apis/odoo-json2.json`, what it changes, whether and how
  it can be undone, and which arguments identify a repeat. The host reads it: an observing agent is
  refused every declared write, and `calendarEventCreate` is `sensitive` (its invitations go to the
  attendees), so an agent is asked for approval before creating an event even when it may act.
  The three that leave text people read — a note's `body`, an activity's `note` — name it as
  `attribution`, so a note an agent writes says who wrote it: "— via Chaser, for Priya" on its
  sponsor's account, "— Chaser (an agent)" on its own.
  `tests/verify-writes.sh` calls every verb through the appliance, reconciles the result against
  Odoo, and undoes it; `verify.sh` runs it only with `VERIFY_WRITES=1`.
- **What a view leaves out is in its Cypher and its description.** Nothing is filtered in a producer's
  arguments without the caller being told. `tests/accuracy/verify_accuracy.py` holds every view to
  that: its rows against Odoo's, what it leaves out against what it says, and no hidden filter.
  `tests/accuracy/seed_edges.py` writes the records a tidy book lacks into a disposable Odoo.
- **It sees what the API key's user sees.** A company of yours that user has no access to is in no
  figure, and nothing here can tell.
- **`probability` is a fraction** (0.65), as the business vocabulary defines it; Odoo's own
  percent is `probabilityPercent` (65). Views that showed `probability` show
  `probabilityPercent` since 0.2.0, and `OdooPipelineReceivables`' `pipeline` column is
  `expectedRevenue`.
- **Known boundaries**: a company group is read four levels down; a book door stops, and says so, at
  50,000 records; Odoo demo data genuinely contains duplicate
  invoice NAMES with distinct ids — everything here keys on ids, which is why that is
  visible rather than silently merged.

## License

Apache-2.0.
