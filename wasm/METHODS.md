# Methods on the Odoo types

Find a customer, a deal or a person with Virtual Cypher, then ask it. The classes in
`handlers.ts` are the types; each public method is something the object can answer about itself.
Every method reads this realm's own types through its own producers, by the object's id, so a
method is a keyed read and never a sweep of the book.

## Why these methods

The question a person asks about one CRM record is nearly always "what is going on with it", and
the answer is spread across records the type only reaches through edges: invoices, deals, chatter,
activities, meetings and the people at the company. Writing those traversals correctly needs
detail a caller should not have to rediscover — that a lost deal is archived and only reached with
`active` in either state, that money is per currency and never summed across, that an activity can
hang on the company or on one of its deals, that a meeting's attendees are people as well as the
company. A method states that once, beside the code that honours it.

**OdooCustomer** — the account manager's questions about one company:

- `owes()` — what it still owes us: posted, unpaid invoices, totalled per currency, with how much
  of it is past due. Collections is the first thing anyone checks before a call.
- `deals()` — every deal with it, open, won and lost, with totals per status and currency. The
  history of the relationship in one list; lost deals are included because they are archived and
  a plain traversal misses them.
- `contacts()` — the people at the company: who to talk to.
- `notes()` — what our people wrote in its chatter, newest first: what sales believes.
- `followUps()` — the activities still to do, on the company and on its deals. Whether anybody has
  picked the account up.
- `meetings()` — meetings in a window (upcoming by default) with the company or any of its people.
- `group()` — its parent company and its subsidiaries, through the realm's own group view.

**OdooLead** — the deal owner's questions:

- `notes()` — the deal's chatter thread, newest first.
- `followUps()` — what is scheduled on the deal.
- `customerOwes()` — what the deal's customer still owes, per currency: selling more to a customer
  who has not paid is a decision worth making knowingly.

**OdooContact** — `notes()`: what was written on the person's own record.

Not offered: anything that writes. Changing a deal, posting a note or booking a meeting stays with
the realm's write operations, where each call can be approved.

## Units and limits

Money is in the invoice's or deal's own currency, major units, never added across currencies.
Dates are as Odoo stores them: invoice and activity dates are business days (YYYY-MM-DD); meeting
start and chatter dates are UTC. "Today", where a method needs it, is the UTC day unless `asOf`
says otherwise. A method whose read did not complete throws, naming what failed, rather than
answer from a partial read.
