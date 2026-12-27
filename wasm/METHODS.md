# Methods on the Odoo types

Find a customer, a deal or an invoice with Virtual Cypher, then ask it what the business wants to
know about it. Each method applies a rule this realm or the business vocabulary already declares,
and its doc comment states that rule. Where no rule is declared, the method returns the facts the
decision needs and gives no verdict. Every read starts from the object's own id and uses this
realm's own types, so a method costs one record's calls and never sweeps the book.

## Design: behaviour, not getters

A list of related records is navigation, and a query does that already. The methods here answer
the questions people ask about a record, and keep the rules behind those answers in one place.

**OdooCustomer**, for an account manager deciding how to treat a company:

- `standing({asOf})` says whether the partner is in good standing or in arrears, by how much in
  each currency, and since when. The rule is OdooInvoice's: a posted invoice with something still
  owed is unpaid, and it is overdue once its due date is before today. In arrears means at least
  one overdue invoice. `since` is the oldest overdue due date. Owing money that is not yet due is
  still good standing, and the amount is reported as outstanding. The answer carries its reasons.
- `exposure()` says what the business has riding on the partner, in each currency: what it owes
  us, plus the open pipeline at face value and weighted (expected revenue times probability).
  These are the same figures OdooAccountSnapshot shows, kept per currency: unqualified leads and
  archived deals are not in the pipeline, and credit notes are not deducted.
- `attention({asOf})` says whether anybody has picked the account up. The vocabulary's rule for
  FollowUp is that an account with a follow-up has been picked up and one with none has not.
  Activities on the partner and on its deals and leads count, whatever their status. Overdue
  activities are those due before asOf. A done activity that Odoo kept (archived) does not count.
- `group()` gives the company's parent and the companies filed directly beneath it, one level
  each way. A group is itself a concept the business uses. Archived companies are in it, marked.

**OdooLead**, for a deal owner and their manager:

- `isSlipping({asOf})` shadows the vocabulary's version with Odoo's own detail. An open deal whose
  expected close date (date_deadline) has passed has slipped. The method adds the facts a manager
  judges staleness by: the stage, the days since it last changed stage, and the days since a person
  last wrote in its chatter. No staleness threshold is declared, so none is applied.
- `customerStanding({asOf})` gives the standing of the deal's customer, by the same rule as
  OdooCustomer.standing. Selling more to a customer in arrears should be a decision someone makes
  knowingly. It is the question OdooPipelineReceivables answers for a whole stage. A deal with no
  customer has no standing to give, so it is refused.

**OdooInvoice**, for collections:

- `isOverdue({asOf})` applies the type's own rule ("overdue means due before today") and gives the
  days overdue and the amount still owed, as money. Only a posted customer invoice with something
  left to pay is owed to us. A draft, a paid invoice, a credit note or a supplier's bill is never
  overdue, and `reason` says which it is.

The doors leave nothing out, so every statement says which records it means, in the words the
realm's views use. Every method above is declared `@Reads()`: the host runs it with writes refused,
and a customer, deal or invoice it is called on is not read again after it.

Value objects: `Money` is `{ amount, currency }`, and a set of them is one per currency, never
added across currencies. A `Standing` is `{ standing, reasons, … }`. Invoice and activity dates are
business days, and chatter dates are UTC. A method whose read did not complete throws, naming what
failed, rather than answer from part of the data. So does one missing an amount, a currency, a
probability, a due date, a flag or a status it needs, one whose record is not in Odoo, and one whose
record names another (a deal's customer, a company's parent) that could not be read.

So "none" is said only of a partner or deal Odoo has: every read starts from its row. An Odoo without the
Invoicing app has no invoices to read, and Worlds gives no warning of it, so there every partner's
standing is good and nothing is owed.

## Commands

`wasm/commands.ts` holds what can be done to a customer (`addNote`, `scheduleFollowUp`, `bookCall`) and to
a deal (`scheduleFollowUp`, `update`), and `neighbors()`, which both have. Each command calls one of the
realm's write operations. `neighbors()` only reads, and says so.

- `addNote` and `scheduleFollowUp` don't ask, and add another each time they are called.
- `bookCall` and `update` ask the owner every time, because `calendarEventCreate` and `leadWrite` say
  `approval: always`. They return at once with `sent: false` and `status: "pending"`; nothing is sent until
  the owner approves. The same call made again says what became of it and never sends twice; if nobody
  answered in three days, it asks again.
- Nothing else can call the operations: `realm.ts` gives their API, `odoowrites`, a `credential` and no `tokenEnv`,
  and Worlds then offers it to this realm's own code alone. So a method decides which fields are sent, and what a
  request says of a record is what the method read.
- `bookCall` and `update` read the record first, and put its name (for a deal also its customer, and what the fields hold and will
  hold) in `context`, so the owner can tell what they are asked about. Odoo ignores what it doesn't know there. The record is read by its id,
  never taken from the object, whose fields the caller supplies.
- `update` takes only the fields whose old value the realm reads. The old values also tell one request
  from the next: without them the host would answer a later change to the same values with the request
  approved for the first, and nothing would be written. If that happens all the same, because the deal has changed back, it
  asks again and names the earlier request. A deal that holds the values already gives
  `unchanged`, and nobody is asked.
- A stage that means won holds the probability at 100, so `update` refuses another one with it. Whether a stage means won is
  read from a deal in it, together with its name.
- `probability` is Odoo's percent there, while a deal's own `probability` is a fraction, so a value between 0
  and 1 is refused.
- `partner_ids` is a plain list of ids, which Odoo's calendar takes as the attendees to set. Its other form,
  `[[6, 0, [id]]]`, mixes numbers and a list, and Worlds refuses an operation that declares that.

The README lists every `status` and what it means.
