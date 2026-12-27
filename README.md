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
- `realm.ts` — says that the classes in `wasm/` are this realm's types, declares the APIs they write with, and
  carries the realm's name, version and description, which must match `realm.yml`. Everything else stays in the
  folders above.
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
   passes that whole file into the container, so no compose edit is needed. `bookCall` and `update` take it only from
   Settings → Keys, so set it there to use them. A key that is there when the realm is installed is connected by itself.
4. The server URL (`servers[0].url`) is the one install-specific fact here — point it at your Odoo as the
   APPLIANCE reaches it (`host.docker.internal:8069` for a host-local demo). It is in `apis/odoo-json2.json` and
   `apis/odoo-writes.json`: change both, or the realm writes to another Odoo than it reads. Odoo's BROWSER
   address is the other, and it is written in two places: `ODOO_BASE` in `apps/prospect.js`, and the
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
| | `addNote(text)` | an internal note in the customer's history, at once; for colleagues, and not emailed to the customer |
| | `scheduleFollowUp({summary, due, note?, kind?})` | a to-do or a call to make, due on a day, at once |
| | `bookCall({title, start, minutes?, description?, sendInvitation?})` | a meeting with the customer, no invitation unless asked; asks the owner first |
| `OdooLead` | `isSlipping({asOf?})` | says whether an open deal is past its expected close date, with its stage and how long it has been quiet |
| | `customerStanding({asOf?})` | the standing of the deal's customer |
| | `scheduleFollowUp(...)` | the same, on a deal |
| | `update({name?, stage_id?, expected_revenue?, probability?, date_deadline?, user_id?, priority?})` | overwrites those fields on the deal; asks the owner first |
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

The four that write return what became of it: `{ sent, status, request, note }`, with Odoo's `id` of a note, a
follow-up or a meeting, and for an update `was`, what the fields held before.

| When | `sent` | `status` | |
|---|---|---|---|
| it went out now | true | `sent` | every note and follow-up; a meeting or an update never does |
| the owner has been asked | false | `pending` | nothing was sent; `request` is the id in Approvals |
| they said yes, now or long ago | true | `approved` | it was sent at that moment, once, and not by this call; `id` is Odoo's |
| they said no | false | `rejected` | nothing was sent; `note` carries their reason |
| Odoo gave no good answer after the yes | false | `unknown` | it may have been sent: look in Odoo |
| the deal holds these values already | false | `unchanged` | nobody was asked |

A note or a follow-up is added again each time it is called. When Odoo refuses one or gives no good answer, the
call fails, and the error doesn't say which: look in Odoo before calling again.

A call to `bookCall` or `update` doesn't wait for the owner: it returns `pending`. To see what they answered, open
the request, or make the same call again: it asks nobody, sends nothing, and returns where that request
stands. Only a request nobody answered in three days, or one that could not be sent, is asked afresh. So
`bookCall` doesn't book the same call twice, even if it was deleted in Odoo since: to book it again on purpose, or
after a no, change the title or the time. (If the customer's name or address changed in Odoo since, it does ask again.)

The owner sees the customer's name and address and the start in UTC, or the deal's title and customer and what the
fields hold and will hold, as the method read them from Odoo when it was called. They are sent along in `context`,
which Odoo ignores. A request's one line cuts a long value short; open the request to see all of it. A new stage or
salesperson is named from the deals that have it, and shown as unknown, with its id, when none has. The request also says
when the new stage means won, which it can only tell from a deal already in it.

`update` asks again when the deal has changed since the last time it was asked, even back to what it was, so the same
values can be set again months later. After a yes it therefore answers `unchanged`, not `approved`. An approved update
is written as it was asked for, over whatever anybody wrote to those fields in the meantime; the others are left
alone, except what Odoo moves itself:

- A stage that means won sets the probability to 100, puts an archived deal back and dates its closing. `update` therefore
  refuses any other probability for a deal in such a stage or moving to one.
- Any other stage clears the closing date, and lets Odoo work out a probability it was working out itself.
- A probability of 100 dates the closing, and one between 0 and 100 clears that date.
- A new salesperson who isn't in the deal's sales team brings their own, and a stage closed to that team becomes the
  first one open to it. The request can't say so: the realm doesn't read who is in which team.

Someone messaging the owner's assistant, or an agent with no authority to act, has any of them held for
the owner first, and then sees that request (`requested`, `status`) instead. There `approved` means the call was
made when the owner said yes, not now: such an agent that adds the same note twice gets the earlier `approved` back,
and nothing is added. For a meeting or an update the owner is then asked twice: to make the call, and to send what it
asks for, which they see in full. The first request then reads as unknown, because the call it allowed
ended with the second still waiting; the second says what happened.

Each class is a gateway namespace named after it in lower case: `odoocustomer`, `odoolead`,
`odooinvoice`. The `Odoo` is not decoration. A namespace that two installed realms both contribute is
withdrawn from both, so a plain `Customer` would lose these methods whenever another realm with one (a
billing realm, say) is installed beside this one. A new class keeps the prefix.

## Honest ledger

- **Verified live**: everything above, against Odoo 19 (2026-08) demo data — including the
  battery, the app's data calls, and the record deep links (`/odoo/<model>/<id>`).
- **Writes, through the API only**: five operations, each Odoo's own method on the record, so record
  rules, chatter and computed fields stay ORM-enforced; a write around the middle tier would be
  a defect, not a shortcut. What the producers read with is the API `odoo` (`apis.yml`, `odoo-json2.json`). The five
  are in `odoo-writes.json`, which `realm.ts` declares as two other APIs, because a method may only call an API that
  `realm.ts` declares and that isn't named after the realm.

  `odoorecords` doesn't ask:
  - `partnerMessagePost`: an internal note on a customer, in plain text. It is for colleagues, and Odoo doesn't email it to the customer: the operation
    takes no subtype, and without one Odoo makes it an internal note.
  - `partnerActivitySchedule` and `leadActivitySchedule`: a to-do on a customer or a deal, due on
    a day. Odoo emails whoever a follow-up is assigned to, a customer's portal login included, so it takes no
    assignee: a person assigns it in Odoo. If the to-do or call activity type has a default user in Odoo, it is theirs.

  `odooasked` says `approval: always`: the owner is asked before every one, whoever calls the
  method and whatever they may do otherwise:
  - `calendarEventCreate`: a meeting, such as a call with the customer. Odoo emails the attendees an invitation
    unless `context` says `no_mail_to_attendees: true`, and a Google calendar synced with it unless `send_updates: false`.
    `bookCall` says both unless asked to invite.
  - `leadWrite`: overwrite a deal's `name`, `stage_id`, `expected_revenue`, `probability` (0 to 100),
    `date_deadline`, `user_id` or `priority`.

  Each declares, as `x-embabel-effect`, what it changes, whether and how it can be undone, and which arguments
  identify a repeat; an observing agent is refused every one. Each API also lists Odoo's health check, because an API
  that writes has to list a read.

  **Only the methods can call `odooasked`.** Odoo's own fields are ids, which don't tell the owner which deal or customer
  it is, nor what a deal holds now. So the methods read that from Odoo and send it along, in words that the request shows
  and Odoo ignores. Those words are right only when a method read them. Worlds keeps an API that names a `credential` and
  no `token-env` to the realm's own code, so `odooasked` names one (`realm.ts`). Worlds may warn that
  `credentials.yml` in `realm.ts` isn't loaded. The methods do use the credential.
  Notes and follow-ups can be called directly too, as `odoorecords_partnerMessagePost`,
  `odoorecords_partnerActivitySchedule` and `odoorecords_leadActivitySchedule`.

  **Updating from before 0.4.0:**
  - Put your Odoo's address in `apis/odoo-writes.json` too, a new file. Until then notes, follow-ups, calls and changes
    to deals go to the demo address.
  - Set `ODOO_API_KEY` again under Settings → Keys, or install the realm again. An update connects no key to the new
    credential. Until then `bookCall` and `update` still ask, but once approved the request fails, and nothing is
    sent; made again afterwards, the call asks again. Everything else goes on as before.
  - `odoo_calendarEventCreate` and `odoo_leadWrite` are gone, and a routine that calls one fails: use `bookCall` and
    `update`. They book for one customer and change only the fields above.
  - Notes and follow-ups now begin with `odoorecords_` instead of `odoo_`. A routine that calls an old name fails.
    A follow-up no longer takes `user_id`, which is ignored, nor the method `assigneeUserId`, which is refused: assign it in Odoo.
  - An agent's authority that names an old one no longer covers anything, and its default applies instead. An agent
    that was to ask before `odoo_partnerMessagePost`, `odoo_partnerActivitySchedule` or
    `odoo_leadActivitySchedule`, or never to call it, may now write notes and follow-ups at once if its default is
    `act`. One that was never to call `odoo_leadWrite` or `odoo_calendarEventCreate` may now ask the owner to.
  - The methods are verbs of their own, and work now where they failed before, so an authority has to name them too.
    For notes, `odoorecords_partnerMessagePost` and `odoocustomer_OdooCustomer_addNote`; for follow-ups,
    `odoorecords_partnerActivitySchedule`, `odoocustomer_OdooCustomer_scheduleFollowUp`,
    `odoorecords_leadActivitySchedule` and `odoolead_OdooLead_scheduleFollowUp`; for a call,
    `odoocustomer_OdooCustomer_bookCall`; for a deal, `odoolead_OdooLead_update`.
  - An agent whose `reach` lists `odoo` needs `odoorecords` for the direct calls, and `odoocustomer` and `odoolead` for
    the methods.

  **Who wrote it.** Odoo shows a note under the name of the user whose API key this realm has. Called directly by an
  agent, a note's `body` and a follow-up's `note` also say so at the end: "— via Chaser, for Priya" on its sponsor's
  account, "— Chaser (an agent)" on its own; a follow-up without a `note` says nothing. Written by a method they
  don't say it, so give the realm a key of a user of its own if readers should tell them from a person's.

  **Who hears of it.** Not the customer, for a note or a follow-up. A colleague hears of a note if they follow
  the customer and chose to hear of notes, and of a follow-up if they are the default user of its activity type. A deal's
  new salesperson is emailed, and so are followers of the deal who chose to hear of its stages: a customer only if somebody
  in Odoo set that for them. The customer hears of a meeting when they are invited, unless it has begun by the time it is
  approved, and may hear of later changes made to it in Odoo. The invitation holds the description, and the name, address
  and phone of the key's user.

  If the key's user syncs their Odoo calendar with Outlook, Outlook invites the customer whatever the request says; so may
  Google, if its first try fails and Odoo repeats it later. And whatever your own Odoo adds, such as automation rules or
  Enterprise apps, runs on these writes as on anybody's, notes and follow-ups included: a rule that emails the customer
  at a new stage does so here. The realm can't see those, so no request mentions them.

  `tests/verify-writes.sh` calls the three direct operations and the two methods that ask through the
  appliance, reconciles the result against Odoo, and undoes it; `verify.sh` runs it only with `VERIFY_WRITES=1`.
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
