#!/usr/bin/env python3
"""Writes the awkward records the accuracy harness needs into a DISPOSABLE Odoo: deals with no customer,
deals archived without being lost, deals at 100% in an open stage, unqualified leads, won deals with no
closing date, two companies of one name, an archived company that still owes money, debtors who are not
customers, a blocked invoice, a credit note, a second currency, a second company of ours, ties at a limit,
a group five levels deep with an archived member, an archived meeting. A tidy book has none of these, so a
view that drops them reconciles there and is wrong elsewhere.

  docker compose -p odoo-accuracy -f stack/compose.yml up -d      (with ODOO_PORT=8079)
  ODOO=http://127.0.0.1:8079 ODOO_KEY=... python3 tests/accuracy/seed_edges.py --yes

It refuses without --yes, and refuses a book that already holds its records."""
import datetime, json, os, sys, urllib.error, urllib.request

ODOO, KEY = os.environ["ODOO"].rstrip("/"), os.environ["ODOO_KEY"]
if "--yes" not in sys.argv:
    sys.exit(f"This writes test records into {ODOO}, which must be disposable. Re-run with --yes.")


def call(model, method, **body):
    req = urllib.request.Request(f"{ODOO}/json/2/{model}/{method}", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"{model}.{method}: HTTP {e.code} {e.read().decode()[:600]}")


def create(model, **vals):
    got = call(model, "create", vals_list=[vals])
    return got[0] if isinstance(got, list) else got


def write(model, rid, **vals):
    call(model, "write", ids=[rid], vals=vals)


def ident(model, domain):
    rows = call(model, "search_read", domain=domain, fields=["id"], limit=1, context={"active_test": False})
    return rows[0]["id"] if rows else None


if ident("res.partner", [["name", "=", "Edge Alpha"]]):
    sys.exit("the edge records are already here")

TODAY = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
stamp = lambda days: (TODAY + datetime.timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
day = lambda days: stamp(days)[:10]

# Currencies and companies of ours. The API user may work in both companies, so both are in the book.
eur, usd = ident("res.currency", [["name", "=", "EUR"]]), ident("res.currency", [["name", "=", "USD"]])
write("res.currency", eur, active=True)
write("res.currency", usd, active=True)
ours = create("res.company", name="Edge Europe Branch", currency_id=eur)
me = ident("res.users", [["login", "=", "admin"]])
call("res.users", "write", ids=[me], vals={"company_ids": [[4, ours]]})

company = lambda name, **v: create("res.partner", name=name, is_company=True, **v)
alpha = company("Edge Alpha", website="https://edge-alpha.example", city="Leeds")
near = company("Edge Alpha Ltd")
coded = company("D171 Edge Alpha")
twin_a, twin_b = company("Edge Twin"), company("Edge Twin")
gone = company("Edge Gone")
supplier = company("Edge Supplier", supplier_rank=1)
odd = company("Edge 100%_O'Brien \\ Co")
person = create("res.partner", name="Edge Person", is_company=False, parent_id=alpha)
write("res.partner", person, parent_id=alpha)

# A group five levels deep, one member archived.
top = company("Edge Group Top")
level, chain = top, []
for n in range(1, 6):
    level = company(f"Edge Group L{n}", parent_id=level)
    chain.append(level)
shut = company("Edge Group Shut", parent_id=top)
write("res.partner", shut, active=False)

new, qualified, won = (ident("crm.stage", [["name", "=", s]]) for s in ("New", "Qualified", "Won"))
stage2 = create("crm.stage", name="Qualified")   # a second stage of the same name


def deal(name, partner, revenue, probability=None, stage=None, **v):
    lid = create("crm.lead", name=name, type=v.pop("type", "opportunity"), partner_id=partner or False,
                 expected_revenue=revenue, stage_id=stage or new, **v)
    if probability is not None:
        write("crm.lead", lid, probability=probability)
    return lid


def lose(lid, reason=None):
    write("crm.lead", lid, active=False, probability=0, **({"lost_reason_id": reason} if reason else {}))


def win(lid):
    write("crm.lead", lid, stage_id=won, probability=100)


reason = ident("crm.lost.reason", [])
deal("Edge open", alpha, 1000, 30, date_deadline=day(20))
deal("Edge open at zero percent", alpha, 500, 0)
deal("Edge open at 100 percent, not won", alpha, 700, 100, stage=qualified)
deal("Edge open, second stage of one name", alpha, 250, 40, stage=stage2)
deal("Edge open, nobody's deal", alpha, 90, 50, user_id=False)
deal("Edge open, nothing expected", alpha, 0, 10)
deal("Edge unqualified lead", alpha, 5555, 20, type="lead")
deal("Edge open, no customer", None, 999999, 60)
w = deal("Edge won", alpha, 2000); win(w)
w = deal("Edge won, no customer", None, 888888); win(w)
w = deal("Edge won, no closing date", alpha, 777777); win(w); write("crm.lead", w, date_closed=False)
w = deal("Edge won, then archived", alpha, 321); win(w); write("crm.lead", w, active=False)
w = deal("Edge won long ago", alpha, 640); win(w); write("crm.lead", w, date_closed="2025-03-31 23:59:59")
w = deal("Edge won the second after", alpha, 641); win(w); write("crm.lead", w, date_closed="2025-04-01 00:00:00")
lose(deal("Edge lost", alpha, 3000), reason)
lose(deal("Edge lost, no customer", None, 666666))
lost = deal("Edge lost long ago", alpha, 123); lose(lost, reason); write("crm.lead", lost, date_closed="2025-03-31 23:59:59")
for name, partner, amount in (("Edge archived, not lost", alpha, 4000), ("Edge archived, no customer", None, 4444)):
    a = deal(name, partner, amount, 35); write("crm.lead", a, active=False, probability=35)
deal("Edge open, archived customer", gone, 1234, 25)
deal("Edge open, a person's", person, 432, 45)
deal("Edge near company's deal", near, 987654, 70)
deal("Edge coded company's deal", coded, 876543, 70)
deal("Edge twin one", twin_a, 11, 50); deal("Edge twin two", twin_b, 22, 50)
for n in range(4):
    deal(f"Edge tie {n}", alpha, 999999, 60)
deal("Edge euro deal", alpha, 600, 50, company_id=ours)
w = deal("Edge euro win", alpha, 610, company_id=ours); win(w)

# Invoices. Every one posted unless it says otherwise; no tax, so the total is the price.
journal = {"currency_id": usd}


def invoice(partner, amount, post=True, kind="out_invoice", currency=usd, **v):
    mid = create("account.move", move_type=kind, partner_id=partner, currency_id=currency, invoice_date=day(-40),
                 invoice_date_due=v.pop("due", day(-10)),
                 invoice_line_ids=[[0, 0, {"name": "Edge work", "quantity": 1, "price_unit": amount, "tax_ids": []}]], **v)
    if post:
        call("account.move", "action_post", ids=[mid])
    return mid


def pay(mid, amount=None):
    ctx = {"active_model": "account.move", "active_ids": [mid]}
    vals = {"amount": amount} if amount else {}
    wid = call("account.payment.register", "create", vals_list=[vals], context=ctx)
    call("account.payment.register", "action_create_payments", ids=wid if isinstance(wid, list) else [wid], context=ctx)


invoice(alpha, 100); part = invoice(alpha, 300); pay(part, 120)
paid = invoice(alpha, 5000); pay(paid)
invoice(alpha, 7000, post=False)
cancelled = invoice(alpha, 8000, post=False); call("account.move", "button_cancel", ids=[cancelled])
invoice(alpha, 60, kind="out_refund")
invoice(alpha, 900, currency=eur)
blocked = invoice(alpha, 450)
call("account.move", "action_toggle_block_payment", ids=[blocked])
for n in range(4):
    invoice(twin_a, 12345.67)
invoice(person, 75)
invoice(gone, 999)
nobody = company("Edge Debtor, not a customer"); invoice(nobody, 654321); write("res.partner", nobody, customer_rank=0)
invoice(supplier, 40, kind="in_invoice")
write("res.partner", gone, active=False)

# Meetings: one upcoming, one past, one archived, one with two guests, one all ours.
meet = lambda name, start, guests, **v: create("calendar.event", name=name, start=stamp(start), stop=stamp(start + 0.04),
                                               partner_ids=[[6, 0, guests]], **v)
meet("Edge review", 3, [alpha]); meet("Edge past review", -3, [alpha])
meet("Edge joint review", 4, [near, twin_a]); off = meet("Edge called off", 5, [alpha]); write("calendar.event", off, active=False)
meet("Edge with a closed account", 6, [gone]); meet("Edge alone", 7, [])
for kind, body in (("comment", "We are ready to sign."), ("notification", "Stage changed")):
    call("mail.message", "create", vals_list=[{"model": "crm.lead", "res_id": ident("crm.lead", [["name", "=", "Edge open"]]),
                                               "message_type": kind, "body": body}])
print("seeded")
