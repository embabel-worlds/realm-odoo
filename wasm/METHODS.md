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
  These are the same figures OdooAccountSnapshot shows, kept per currency.
- `attention({asOf})` says whether anybody has picked the account up. The vocabulary's rule for
  FollowUp is that an account with a follow-up has been picked up and one with none has not.
  Activities on the partner and on its deals both count. Overdue activities are those due before
  asOf. Done activities leave Odoo, so every activity found is still to do.
- `group()` gives the company's parent and its subsidiaries, up to four levels down, the way
  OdooCompanyGroupById reads them. A group is itself a concept the business uses.

**OdooLead**, for a deal owner and their manager:

- `isSlipping({asOf})` shadows the vocabulary's version with Odoo's own detail. An open deal whose
  expected close date (date_deadline) has passed has slipped. The method adds the facts a manager
  judges staleness by: the stage, the days since it last changed stage, and the days since the
  last note in its chatter. No staleness threshold is declared, so none is applied.
- `customerStanding({asOf})` gives the standing of the deal's customer, by the same rule as
  OdooCustomer.standing. Selling more to a customer in arrears should be a decision someone makes
  knowingly. It is the question OdooPipelineReceivables answers for a whole stage.
- `weighted()` comes from the vocabulary.

**OdooInvoice**, for collections:

- `isOverdue({asOf})` applies the type's own rule ("overdue means due before today") and gives the
  days overdue and the amount still owed, as money.

Writes are left out. Changing a deal, posting a note or booking a meeting stays with the realm's
write operations, where each call can be approved.

Value objects: `Money` is `{ amount, currency }`, and a set of them is one per currency, never
added across currencies. A `Standing` is `{ standing, reasons, … }`. Invoice and activity dates are
business days, and chatter dates are UTC. A method whose read did not complete throws, naming what
failed, rather than answer from part of the data.

## Carried over unchanged

The realm's compiled bundle (src/api/, dist/) already gives its types commands, and `neighbors()` on
every type. A realm.ts realm builds its types from wasm/handlers.ts instead of that bundle, so
`wasm/commands.ts` carries the same commands over: same names, arguments and doc comments, calling
the same write operations. With it, these types keep every method they had and gain the ones above.
None of these commands is called while the methods are verified.
