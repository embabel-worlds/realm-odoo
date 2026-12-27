#!/usr/bin/env python3
"""Does every view say what it covers, and cover what it says? Three questions of each view in the realm:

  ROWS    Are its rows exactly Odoo's? Odoo's records are read directly, once, and the rows each view's
          DESCRIPTION promises are worked out here, in Python, from those records: never from the view's
          Cypher or the producers' domains. Every column, the order, and where a limit cuts are compared.
  SAID    What does it leave out, how many records is that in this book, and does its description say so, early
          and without claiming to be the answer?
  HIDDEN  Does it read through a filter written outside its Cypher (a producer's fixed arguments, Odoo's own
          habit of leaving archived records out, a cap with no paging)? Such a filter reaches no caller.

  ODOO=http://127.0.0.1:8069 ODOO_KEY=... APPLIANCE=http://127.0.0.1:4342 AUTH=user:pass \\
    python3 tests/accuracy/verify_accuracy.py [--view Name] [--json out.json]

It only reads Odoo (search_read, one request at a time). REALM_DIR is the realm whose files are checked, this
one by default. A tidy book cannot tell a view that drops records from one that does not: run it against a book
with the awkward ones too (seed_edges.py, in a disposable Odoo). The two views that call a model are run with
the model call taken out, so their figures are checked and their prose and labels are not. Exits 1 on any
difference."""
import base64, collections, json, os, re, sys, urllib.error, urllib.request
import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
REALM = os.environ.get("REALM_DIR", os.path.join(HERE, "..", ".."))
ODOO, APPLIANCE = os.environ.get("ODOO", "http://127.0.0.1:8069").rstrip("/"), os.environ.get("APPLIANCE", "http://127.0.0.1:4342").rstrip("/")
exec(open(os.path.join(HERE, "..", "lib", "short.py")).read())
AUTH = "Bearer " + os.environ["TOKEN"] if os.environ.get("TOKEN") else "Basic " + base64.b64encode(os.environ["AUTH"].encode()).decode()


def post(url, body, auth):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Authorization": auth, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return json.loads(r.read().decode(), strict=False)
    except urllib.error.HTTPError as e:
        text = e.read().decode()
        try:
            return {"status": "REFUSED", "error": json.loads(text, strict=False)}
        except ValueError:
            return {"status": "REFUSED", "error": text[:300]}


# ── Odoo's records, read whole ────────────────────────────────────────────────────────────────────────────
def odoo(model, fields, archived=True, domain=()):
    rows, every = [], [["active", "in", [True, False]]] if archived else []
    while True:
        page = post(f"{ODOO}/json/2/{model}/search_read",
                    {"domain": every + list(domain), "fields": fields, "order": "id", "limit": 2000, "offset": len(rows)},
                    "Bearer " + os.environ["ODOO_KEY"])
        if not isinstance(page, list):
            sys.exit(f"Odoo refused {model}: {str(page)[:300]}")
        rows += page
        if len(page) < 2000:
            return rows


one = lambda pair: pair[0] if pair else None
name = lambda pair: pair[1] if pair else None
text = lambda v: None if v is False else v
day = lambda v: v[:10] if v else None
iso = lambda v: v.replace(" ", "T") + "Z" if v else None

PARTNERS = {p["id"]: p for p in odoo("res.partner", ["name", "email", "website", "city", "active", "is_company", "customer_rank",
                                                    "supplier_rank", "parent_id", "user_id"])}
LEADS = odoo("crm.lead", ["name", "type", "active", "won_status", "probability", "partner_id", "stage_id", "user_id", "expected_revenue",
                          "company_currency", "date_closed", "date_deadline", "lost_reason_id"])
MOVES = odoo("account.move", ["name", "move_type", "state", "payment_state", "amount_residual", "currency_id", "partner_id",
                              "invoice_date_due"], archived=False)
MEETINGS = odoo("calendar.event", ["name", "start", "partner_ids", "active"])
TODAY = os.environ.get("TODAY") or __import__("datetime").date.today().isoformat()


def status(l):
    """One deal, one status: Odoo's own won_status, with a deal archived but not lost told apart from an open one."""
    return l["won_status"] if l["won_status"] != "pending" else "open" if l["active"] else "archived"


DEALS = [l for l in LEADS if l["type"] == "opportunity"]
OPEN = [l for l in DEALS if status(l) == "open"]
COVERS = {"all": {"open", "won", "lost", "archived"}, "not_lost": {"open", "won", "archived"},
          **{s: {s} for s in ("open", "won", "lost", "archived")}}
INVOICES = [m for m in MOVES if m["move_type"] == "out_invoice"]
OWED = [m for m in INVOICES if m["state"] == "posted" and m["payment_state"] in ("not_paid", "partial", "blocked")]
COMPANIES = [p for p in PARTNERS.values() if p["is_company"]]
by = lambda rows, key: {k: [r for r in rows if key(r) == k] for k in dict.fromkeys(map(key, rows))}
DEALS_OF, OWED_BY = by(DEALS, lambda l: one(l["partner_id"])), by(OWED, lambda m: one(m["partner_id"]))
KIDS = by([p for p in COMPANIES if p["parent_id"]], lambda p: one(p["parent_id"]))
who = lambda pid: PARTNERS.get(pid, {}).get("name")
cur = lambda l: name(l["company_currency"])
total = lambda rows, f: round(sum(f(r) for r in rows), 2)
revenue = lambda l: l["expected_revenue"]
sid = lambda v: None if v is None else str(v)
relation = lambda p: "customer" if p["customer_rank"] > 0 else "other" if p["supplier_rank"] > 0 else "prospect"


# ── What each description promises ─────────────────────────────────────────────────────────────────────────
def ranked(rows, f, limit):
    return sorted(rows, key=lambda r: (-f(r), -r["id"]))[:limit]


def open_pipeline(minProbability=0, limit=100):
    rows = [l for l in OPEN if l["probability"] >= minProbability]
    return [{"leadId": sid(l["id"]), "opportunity": l["name"], "customerId": sid(one(l["partner_id"])), "customer": who(one(l["partner_id"])),
             "stage": name(l["stage_id"]), "salesperson": name(l["user_id"]), "expectedRevenue": revenue(l), "currency": cur(l),
             "probabilityPercent": l["probability"], "expectedClose": text(l["date_deadline"]),
             "openDealsInCurrency": sum(cur(x) == cur(l) for x in rows),
             "expectedRevenueInCurrency": total([x for x in rows if cur(x) == cur(l)], revenue)} for l in ranked(rows, revenue, limit)]


def open_total(minProbability=0):
    groups = by([l for l in OPEN if l["probability"] >= minProbability], cur)
    rows = [{"openDeals": len(g), "expectedRevenue": total(g, revenue), "currency": c} for c, g in groups.items()]
    return sorted(rows, key=lambda r: -r["expectedRevenue"]) or [{"openDeals": 0, "expectedRevenue": 0, "currency": None}]


def split(field, label, idlabel):
    def rows(status_=None, **kw):
        wanted = [l for l in DEALS if status(l) in COVERS[kw.get("status", "open")]]
        weighted = lambda l: revenue(l) * l["probability"] / 100
        out = []
        for (key, st, c), g in by(wanted, lambda l: (one(l[field]), status(l), cur(l))).items():
            same = [l for l in wanted if cur(l) == c]
            out.append({label: name(g[0][field]), "status": st, "deals": len(g), "openDeals": len(g) if st == "open" else 0,
                        "expectedRevenue": total(g, revenue), "weightedRevenue": total(g, weighted), "currency": c, idlabel: sid(key),
                        "totalDealsInCurrency": len(same), "totalExpectedRevenueInCurrency": total(same, revenue),
                        "totalWeightedRevenueInCurrency": total(same, weighted)})
        return sorted(out, key=lambda r: (-r["expectedRevenue"], r[label] is None, r[label] or "", r[idlabel] or "", r["status"]))
    return rows


def decided(kind, title, dayname, count, value):
    def rows(since="", until="", limit=20):
        inside = [l for l in DEALS if status(l) == kind and (not since or (day(l["date_closed"]) or "") >= since)
                  and (not until or (l["date_closed"] and day(l["date_closed"]) <= until))]
        return [{"leadId": sid(l["id"]), title: l["name"], "customerId": sid(one(l["partner_id"])), "customer": who(one(l["partner_id"])),
                 "value": revenue(l), "currency": cur(l), "salesperson": name(l["user_id"]), dayname: day(l["date_closed"]),
                 **({"closedAt": iso(l["date_closed"])} if kind == "won" else {"lostReason": name(l["lost_reason_id"])}),
                 count: sum(cur(x) == cur(l) for x in inside), value: total([x for x in inside if cur(x) == cur(l)], revenue)}
                for l in ranked(inside, revenue, limit)]
    return rows


residual = lambda m: m["amount_residual"]
coin = lambda m: name(m["currency_id"])


def receivables(limit=50):
    rows = []
    for (pid, c), g in by(OWED, lambda m: (one(m["partner_id"]), coin(m))).items():
        rows.append({"customerId": sid(pid), "customer": who(pid), "email": text(PARTNERS[pid]["email"]), "unpaidInvoices": len(g),
                     "totalOwed": total(g, residual), "currency": c, "archived": not PARTNERS[pid]["active"],
                     "debtorsInCurrency": len({one(m["partner_id"]) for m in OWED if coin(m) == c}),
                     "totalOwedInCurrency": total([m for m in OWED if coin(m) == c], residual)})
    return sorted(rows, key=lambda r: (-r["totalOwed"], -int(r["customerId"])))[:limit]


def outstanding(limit=10):
    return [{"invoiceId": sid(m["id"]), "invoice": m["name"], "customerId": sid(one(m["partner_id"])), "customer": who(one(m["partner_id"])),
             "owed": residual(m), "currency": coin(m), "due": text(m["invoice_date_due"]), "status": m["payment_state"],
             "invoicesInCurrency": sum(coin(x) == coin(m) for x in OWED),
             "totalOwedInCurrency": total([x for x in OWED if coin(x) == coin(m)], residual)} for m in ranked(OWED, residual, limit)]


def pipeline_receivables(stage="Proposition", limit=50):
    rows, at = [], [l for l in DEALS if l["active"] and name(l["stage_id"]) == stage]
    for l in at:
        pid = one(l["partner_id"])
        for m in OWED_BY.get(pid, [None]) if pid else [None]:
            rows.append({"customerId": sid(pid), "customer": who(pid), "email": text(PARTNERS[pid]["email"]) if pid else None, "leadId": sid(l["id"]),
                         "opportunity": l["name"], "status": status(l), "expectedRevenue": revenue(l), "currency": cur(l),
                         "probabilityPercent": l["probability"], "invoiceId": sid(m["id"]) if m else None, "invoice": m["name"] if m else None,
                         "owed": residual(m) if m else None, "owedCurrency": coin(m) if m else None,
                         "due": text(m["invoice_date_due"]) if m else None})
    rows.sort(key=lambda r: (r["customer"] is None, r["customer"] or "", int(r["leadId"]), -(r["owed"] or 0), int(r["invoiceId"] or 0)))
    return [{**r, "dealsAtStage": len(at), "rowsInAll": len(rows)} for r in rows][:limit]


def near(asked):
    found = sorted((p for p in COMPANIES if asked.lower() in p["name"].lower()), key=lambda p: (len(p["name"]), p["id"]))
    return [f"{p['name']} (id {p['id']})" for p in found[:5]]


def asked_for(company, by_id=False):
    """The companies of exactly this name, or a lone None, with what a row says of the match."""
    exact = [p for p in COMPANIES if p["name"] == company or (by_id and str(p["id"]) == company)]
    for p in sorted(exact, key=lambda p: p["id"]) or [None]:
        yield p, {"match": "exact" if p else "NO COMPANY HAS THIS EXACT NAME",
                  "companiesWithThisName": sum(q["name"] == p["name"] and company.lower() in q["name"].lower() for q in COMPANIES) if p else 0,
                  "otherCompaniesWithNearNames": [] if p else near(company)}


def snapshot(company):
    rows = []
    for p, said in asked_for(company):
        deals, owed = DEALS_OF.get(p["id"], []) if p else [], OWED_BY.get(p["id"], []) if p else []
        monies, coins = by(deals, cur), by(owed, coin)
        of = lambda s: [l for l in deals if status(l) == s]
        figure = lambda groups, f: None if not p or len(groups) > 1 else f(next(iter(groups.values()), []))
        rows.append({**said, "customerId": sid(p and p["id"]), "company": p and p["name"], "website": p and text(p["website"]),
                     "relationship": p and relation(p), "accountOwner": p and name(p["user_id"]), "archived": p and not p["active"],
                     "owed": figure(coins, lambda g: total(g, residual)), "owedCurrency": next(iter(coins)) if len(coins) == 1 else None,
                     "unpaidInvoices": len(owed) if p else None, **{f"{s}Deals": len(of(s)) if p else None for s in ("open", "won", "lost", "archived")},
                     "openPipeline": figure(monies, lambda g: total([l for l in g if status(l) == "open"], revenue)),
                     "wonValue": figure(monies, lambda g: total([l for l in g if status(l) == "won"], revenue)),
                     "currency": next(iter(monies)) if len(monies) == 1 else None,
                     "owedByCurrency": [{"currency": c, "owed": total(g, residual), "invoices": len(g)} for c, g in coins.items()],
                     "dealValueByCurrency": [{"currency": c, "openPipeline": total([l for l in g if status(l) == "open"], revenue),
                                              "wonValue": total([l for l in g if status(l) == "won"], revenue)} for c, g in monies.items()]})
    return rows


def company_deals(company, status="", since="", until=""):
    rows = []
    for p, said in asked_for(company, by_id=True):
        close = lambda l: day(l["date_closed"]) if l["won_status"] != "pending" else text(l["date_deadline"])
        deals = [l for l in DEALS_OF.get(p["id"], []) if globals()["status"](l) in COVERS[status or "all"]
                 and (not since or (close(l) or "") >= since) and (not until or (close(l) and close(l) <= until))] if p else []
        order = {"open": 0, "won": 1, "lost": 2, "archived": 3}
        for l in sorted(deals, key=lambda l: (order[globals()["status"](l)], -revenue(l), l["id"])) or [None]:
            rows.append({**said, "customerId": sid(p and p["id"]), "customer": p and p["name"], "leadId": sid(l and l["id"]),
                         "opportunity": l and l["name"], "status": l and globals()["status"](l), "stage": l and name(l["stage_id"]),
                         "salesperson": l and name(l["user_id"]), "expectedRevenue": l and revenue(l), "currency": l and cur(l),
                         "probabilityPercent": l and l["probability"], "closeOn": l and close(l), "dealsFound": len(deals) if p else None,
                         "archived": p and not p["active"]})
    return rows


FIND_NONE = ('NO COMPANY IS NAMED EXACTLY "{0}" in the CRM: the answer for that name is none. Do not answer with another company, however similar its name. '
             'A company named with any other word or suffix (AB, Ltd, Inc, GmbH, Group) is another company.')
FIND_HOW = " To help with part of a name, or a mistyped one, similar: true lists similar names to ask the person about."


def find(name, similar=False, limit=20):
    """One row per company of exactly this name, or one row saying none has it; near names only when asked, with no id."""
    base = {"askedFor": name, "exactName": False, "customerId": None, "company": None, "website": None, "city": None, "relationship": None,
            "archived": None, "similarCompany": None}
    near = sorted({p["name"] for p in COMPANIES if name.lower() in p["name"].lower() and p["name"] != name},
                  key=lambda n: (abs(len(n) - len(name)), not n.lower().startswith(name.lower()), n))[:limit] if similar else []
    exact = sorted((p for p in COMPANIES if p["name"] == name), key=lambda p: p["id"])
    full = {p["name"] for p in COMPANIES if name.lower() in p["name"].lower() and p["name"] != name}
    rows = [{**base, "exactName": True, "customerId": sid(p["id"]), "company": p["name"], "website": text(p["website"]), "city": text(p["city"]),
             "relationship": relation(p), "archived": not p["active"],
             "note": f'The records of exactly "{p["name"]}" only. If the question names it with any other word or suffix (AB, Ltd, Inc, GmbH, Group), '
                     "that is another company: look up the whole name."} for p in exact]
    if not exact:
        tail = f" Similar names found, to ask the person about and not to answer with: {len(full)}." if similar else FIND_HOW
        rows = [{**base, "note": FIND_NONE.format(name) + tail}]
    return rows + [{**base, "similarCompany": n, "note": f'A different company, not "{name}". Its records belong to it, never to "{name}".'} for n in near]


def name_finder():
    """What the finder must say, asked of the running appliance: the exact name, a missing one, a shortened one, and similar: true."""
    top = NAMES[0]
    shorter = next((p["name"][:-1] for p in COMPANIES if len(p["name"]) > 4 and p["name"][:-1] not in {q["name"] for q in COMPANIES}
                    and any(p["name"][:-1].lower() in q["name"].lower() for q in COMPANIES)), top[:-1])
    ask_ = lambda **kw: ask("OdooFindCompany", kw)[1]
    wrong = []
    rows = ask_(name=top)
    if not rows or any(not r["exactName"] or r["company"] != top or r.get("similarCompany") for r in rows):
        wrong.append(f"the exact name {top!r}: {[(r.get('company'), r.get('similarCompany')) for r in rows][:3]}")
    for label, name_ in (("a missing name", "No such company at all"), ("a shortened name", shorter)):
        rows = ask_(name=name_)
        if len(rows) != 1 or rows[0]["exactName"] or rows[0].get("customerId") or rows[0].get("similarCompany") or "NO COMPANY IS NAMED EXACTLY" not in rows[0]["note"]:
            wrong.append(f"{label} {name_!r} is not one row saying no company has it: {len(rows)} rows, e.g. {json.dumps(rows[:1])[:200]}")
    rows = ask_(name=shorter, similar=True)
    similar = [r for r in rows if r.get("similarCompany")]
    if not similar or any(r.get("customerId") or r["exactName"] or r["similarCompany"] == shorter or shorter.lower() not in r["similarCompany"].lower() for r in similar):
        wrong.append(f"similar: true for {shorter!r}: {len(similar)} similar names, e.g. {json.dumps(similar[:1])[:200]}")
    return "; ".join(wrong) or None


def group_rows(p, said):
    if not p:
        return [{**said, "companyId": None, "company": None, "parentId": None, "subsidiaryId": None}]
    up = PARTNERS.get(one(p["parent_id"])) if p["parent_id"] else None
    level, below = [(p, [p["name"]])], []
    for depth in range(1, 5):
        level = [(k, chain + [k["name"]]) for q, chain in level for k in KIDS.get(q["id"], [])]
        below += [(depth, k, chain) for k, chain in level]
    below.sort(key=lambda b: (b[0], b[1]["name"], b[1]["id"]))
    return [{**said, "companyId": sid(p["id"]), "company": p["name"], "website": text(p["website"]), "parentId": sid(up and up["id"]),
             "parent": up and up["name"], "subsidiaryId": sid(s and s["id"]), "subsidiary": s and s["name"],
             "subsidiaryWebsite": s and text(s["website"]), "subsidiaryRelationship": s and relation(s), "depth": depth, "chain": chain,
             "archived": not p["active"], "subsidiaryArchived": s and not s["active"]}
            for depth, s, chain in below or [(0, None, [p["name"]])]]


def group(company):
    return [r for p, said in asked_for(company) for r in group_rows(p, said)]


def group_by_id(companyId):
    p = next((p for p in COMPANIES if str(p["id"]) == companyId), None)
    return group_rows(p, {"match": "exact" if p else "NO COMPANY HAS THIS ID"})


def group_search(nameContains):
    hits = sorted((p for p in COMPANIES if nameContains.lower() in p["name"].lower()), key=lambda p: (p["name"], p["id"]))
    return [r for p in hits for r in group_rows(p, {})]


def briefing(customer=""):
    rows = []
    for m in MEETINGS:
        if not m["active"] or iso(m["start"]) < TODAY:
            continue
        for pid in m["partner_ids"] or [None]:
            if customer and who(pid) != customer:
                continue
            coins = by(OWED_BY.get(pid, []) if pid else [], coin)
            rows.append({"meetingId": sid(m["id"]), "meeting": m["name"], "starts": iso(m["start"]), "customerId": sid(pid), "customer": who(pid),
                         "owed": None if len(coins) > 1 else total(next(iter(coins.values()), []), residual),
                         "owedCurrency": next(iter(coins)) if len(coins) == 1 else None, "unpaidInvoices": sum(map(len, coins.values()))})
    return sorted(rows, key=lambda r: (r["starts"], int(r["meetingId"]), int(r["customerId"] or 0)))


def triage(triage="", limit=50):
    return [{"leadId": sid(l["id"]), "deal": l["name"], "customerId": sid(one(l["partner_id"])), "customer": who(one(l["partner_id"])),
             "revenue": revenue(l), "currency": cur(l), "probabilityPercent": l["probability"]} for l in ranked(OPEN, revenue, limit)]


# ── The arguments each is asked with, chosen from the book by what they test, never by name ──────────────────
def names_to_ask():
    count = collections.Counter(p["name"] for p in COMPANIES)
    busy = lambda p: (-len(DEALS_OF.get(p["id"], [])) - len(OWED_BY.get(p["id"], [])), p["id"])
    contained = lambda p: sum(p["name"].lower() in q["name"].lower() for q in COMPANIES) > count[p["name"]]
    first = lambda rows: next((p["name"] for p in sorted(rows, key=busy)), None)
    unique = [p for p in COMPANIES if count[p["name"]] == 1]
    picks = [first(unique), first([p for p in unique if p["active"]][:400:7]), first([p for p in unique if contained(p)]),
             first([p for p in COMPANIES if count[p["name"]] > 1]), first([p for p in COMPANIES if not p["active"]]),
             first([p for p in unique if len(by(DEALS_OF.get(p["id"], []), cur)) > 1]),
             first([p for p in COMPANIES if re.search(r"[%_'\\]", p["name"])])]
    top = picks[0] or "Nobody"
    return list(dict.fromkeys(n for n in picks + [top[:-1], top.lower(), top + " Ltd", "No such company at all"] if n))


NAMES = names_to_ask()
IDS = [str(next(p["id"] for p in COMPANIES if p["name"] == n)) for n in NAMES if any(p["name"] == n for p in COMPANIES)][:3]
PARENTS = sorted(KIDS, key=lambda k: (-len(KIDS[k]), k))[:2]
TOPS = [k for k in KIDS if not PARTNERS[k]["parent_id"]][:1]
STAGES = [s for s, _ in collections.Counter(name(l["stage_id"]) for l in DEALS).most_common()]
DAYS = sorted({day(l["date_closed"]) for l in DEALS if l["won_status"] != "pending" and l["date_closed"]})
WINDOWS = [{"since": DAYS[0], "until": DAYS[0]}, {"since": DAYS[-1]}, {"until": DAYS[0]}, {"since": "1900-01-01", "until": "9999-12-31"},
           {"since": "1901-01-01", "until": "1901-12-31"}] if DAYS else []
STATUSES = [{"status": s} for s in ("open", "not_lost", "all", "won", "lost", "archived")]
BIG = 1000000
left = lambda rows, said: (len(rows) if isinstance(rows, list) else rows, said)
not_open = [l for l in DEALS if status(l) != "open"]
UNQUALIFIED = ("unqualified leads", lambda kw: sum(l["type"] != "opportunity" for l in LEADS), r"unqualified lead")
ARCHIVED = ("deals archived without being lost", lambda kw: sum(status(l) == "archived" for l in DEALS), r"archived")
WON = ("won deals", lambda kw: sum(status(l) == "won" for l in DEALS), r"\bwon\b")
LOST = ("lost deals", lambda kw: sum(status(l) == "lost" for l in DEALS), r"\blost\b")
CREDIT = ("unpaid credit notes", lambda kw: sum(m["move_type"] == "out_refund" and m["state"] == "posted" and m["amount_residual"] > 0 for m in MOVES), r"credit note")
DRAFT = ("draft and cancelled invoices", lambda kw: sum(m["state"] != "posted" for m in INVOICES), r"draft")
PAID = ("paid invoices", lambda kw: sum(m["state"] == "posted" and m not in OWED for m in INVOICES), r"paid")
GONE = ("archived companies", lambda kw: sum(not p["active"] for p in COMPANIES), r"archived")
PEOPLE = ("people, not companies", lambda kw: sum(not p["is_company"] for p in PARTNERS.values()), r"people|person")
NOBODY = ("deals with no customer (kept, customer empty)", lambda kw: sum(not l["partner_id"] for l in OPEN), r"no customer|customer empty|empty when")
over = lambda rows, default: ("rows beyond the default limit", lambda kw: max(0, len(rows(limit=BIG)) - default), r"top `limit`|at most `limit`")
DEEPER = ("companies five levels down or more", lambda kw: deeper(), r"four levels|five or more levels")
CURRENCIES = ("other currencies (never added together)", lambda kw: max(0, len({cur(l) for l in DEALS}) - 1), r"currenc")


def deeper():
    depth = lambda p, seen=(): 0 if not p["parent_id"] or p["id"] in seen else 1 + depth(PARTNERS.get(one(p["parent_id"]), p), seen + (p["id"],))
    return sum(depth(p) > 4 for p in COMPANIES)


stage_view, owner_view = split("stage_id", "stage", "stageId"), split("user_id", "salesperson", "salespersonId")
wins, losses = decided("won", "win", "closedOn", "winsInCurrency", "valueWonInCurrency"), decided("lost", "deal", "lostOn", "lossesInCurrency", "valueLostInCurrency")
DECIDED_CASES = [{}, {"limit": 3}, {"limit": BIG}] + [{**w, "limit": BIG} for w in WINDOWS]
VIEWS = {
    "OdooPipelineReceivables": (pipeline_receivables, [{}] + [{"stage": s, "limit": n} for s in STAGES[:3] for n in (7, BIG)],
                                [("archived and lost deals", lambda kw: sum(not l["active"] for l in DEALS), r"archived"), UNQUALIFIED, CREDIT,
                                 ("rows beyond the default limit, all stages", lambda kw: sum(max(0, len(pipeline_receivables(s, BIG)) - 50) for s in STAGES), r"at most `limit`"), NOBODY]),
    "OdooReceivablesByCustomer": (receivables, [{}, {"limit": 3}, {"limit": BIG}], [DRAFT, PAID, CREDIT, over(receivables, 50),
                                  ("debtors Odoo does not rank a customer, or archived (kept)", lambda kw: sum(not PARTNERS[p]["active"] or PARTNERS[p]["customer_rank"] <= 0 for p in OWED_BY), r"archived")]),
    "OdooOpenPipeline": (open_pipeline, [{}, {"limit": 7}, {"minProbability": 60, "limit": 10}, {"minProbability": 100}, {"limit": BIG}],
                         [WON, LOST, ARCHIVED, UNQUALIFIED, NOBODY, over(open_pipeline, 100), CURRENCIES]),
    "OdooOpenPipelineTotal": (open_total, [{}, {"minProbability": 60}, {"minProbability": 101}], [WON, LOST, ARCHIVED, UNQUALIFIED, NOBODY, CURRENCIES]),
    "OdooPipelineByStage": (stage_view, [{}] + STATUSES, [WON, LOST, ARCHIVED, UNQUALIFIED, NOBODY, CURRENCIES]),
    "OdooPipelineBySalesperson": (owner_view, [{}] + STATUSES, [WON, LOST, ARCHIVED, UNQUALIFIED, NOBODY, CURRENCIES]),
    "OdooWins": (wins, DECIDED_CASES, [LOST, ARCHIVED, ("open deals", lambda kw: len(OPEN), r"\bopen\b"), NOBODY, over(wins, 20),
                 ("won with no closing day (in no window)", lambda kw: sum(status(l) == "won" and not l["date_closed"] for l in DEALS), r"no closing day")]),
    "OdooLosses": (losses, DECIDED_CASES, [WON, ARCHIVED, ("open deals", lambda kw: len(OPEN), r"\bopen\b"), NOBODY, over(losses, 20),
                   ("lost with no closing day (in no window)", lambda kw: sum(status(l) == "lost" and not l["date_closed"] for l in DEALS), r"no closing day")]),
    "OdooCustomerCount": (lambda: [{"customers": sum(p["customer_rank"] > 0 and p["active"] for p in PARTNERS.values())}], [{}],
                          [("archived customers", lambda kw: sum(p["customer_rank"] > 0 and not p["active"] for p in PARTNERS.values()), r"archived"),
                           ("prospects", lambda kw: sum(p["customer_rank"] <= 0 and p["is_company"] for p in PARTNERS.values()), r"prospect")]),
    "OdooOutstandingInvoices": (outstanding, [{}, {"limit": 3}, {"limit": BIG}], [DRAFT, PAID, CREDIT, over(outstanding, 10)]),
    "OdooCompanies": (lambda: [{"customerId": sid(p["id"]), "company": p["name"], "website": text(p["website"]), "city": text(p["city"]), "relationship": relation(p),
                                "accountOwner": name(p["user_id"])} for p in sorted(COMPANIES, key=lambda p: (p["name"], p["id"])) if p["active"]], [{}], [GONE, PEOPLE]),
    "OdooAccountSnapshot": (snapshot, [{"company": n} for n in NAMES], [CREDIT, DRAFT, UNQUALIFIED, ARCHIVED, GONE, PEOPLE,
                            ("names more than one company has", lambda kw: sum(c > 1 for c in collections.Counter(p["name"] for p in COMPANIES).values()), r"share"),
                            ("no exact match", lambda kw: 1, r"no company of that exact name")]),
    "OdooFindCompany": (find, [{"name": n} for n in NAMES] + [{"name": n, "similar": True} for n in NAMES]
                        + [{"name": NAMES[0][:3], "similar": True, "limit": 4}, {"name": NAMES[0][:3]}],
                        [PEOPLE, GONE, ("similar names beyond the limit", lambda kw: max(0, len(find(NAMES[0][:3], True, BIG)) - 21), r"at most `limit`")]),
    "OdooCompanyDeals": (company_deals, [{"company": n} for n in NAMES + IDS] + [{"company": NAMES[0], **s} for s in STATUSES]
                         + [{"company": NAMES[0], **w} for w in WINDOWS],
                         [UNQUALIFIED, ARCHIVED, PEOPLE, GONE, ("no exact match", lambda kw: 1, r"no company of that exact name"),
                          ("names more than one company has", lambda kw: sum(c > 1 for c in collections.Counter(p["name"] for p in COMPANIES).values()), r"share")]),
    "OdooCompanyGroup": (group, [{"company": n} for n in NAMES + [PARTNERS[k]["name"] for k in PARENTS + TOPS]],
                         [DEEPER, GONE, PEOPLE, ("no exact match", lambda kw: 1, r"no company of that exact name")]),
    "OdooCompanyGroupById": (group_by_id, [{"companyId": i} for i in dict.fromkeys(IDS + [str(k) for k in PARENTS + TOPS] + ["99999999"])], [DEEPER, GONE]),
    "OdooCompanyGroupSearch": (group_search, [{"nameContains": n} for n in NAMES[-5:]] + [{"nameContains": PARTNERS[k]["name"][:-1].lower()} for k in TOPS], [DEEPER, GONE, PEOPLE]),
    "OdooMeetingBriefing": (briefing, [{}] + [{"customer": who(p)} for m in MEETINGS for p in m["partner_ids"][:1] if iso(m["start"]) >= TODAY][:2],
                            [("past meetings", lambda kw: sum(iso(m["start"]) < TODAY for m in MEETINGS), r"past"),
                             ("archived meetings to come", lambda kw: sum(not m["active"] and iso(m["start"]) >= TODAY for m in MEETINGS), r"archived"), CREDIT]),
    "OdooDealTriage": (triage, [{}, {"limit": 7}], [WON, LOST, ARCHIVED, UNQUALIFIED, NOBODY, over(triage, 50)]),
}


# ── Asking the appliance ────────────────────────────────────────────────────────────────────────────────────
SPECS = {v["name"]: v for f in sorted(os.listdir(os.path.join(REALM, "views"))) for v in yaml.safe_load(open(os.path.join(REALM, "views", f)))}


def without_model(cypher, args):
    """The view's own statement with each model call replaced by the text it would have judged."""
    for k, v in args.items():
        cypher = re.sub(r"\$" + k + r"\b", lambda _: str(v) if isinstance(v, int) else "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'", cypher)
    while m := re.search(r"\b(?:synthesize|classify)\(", cypher):
        depth, quote, cuts, i = 1, False, [], m.end()
        while depth:
            c = cypher[i]
            if c == "'":
                quote = not quote
            elif not quote:
                depth += (c in "([{") - (c in ")]}")
                if c == "," and depth == 1:
                    cuts.append(i)
            i += 1
        cypher = cypher[:m.start()] + "(" + cypher[m.end():cuts[0]] + ")" + cypher[i:]
    return cypher


def chatter_door():
    """A deal's thread through HAS_MESSAGE, for the 25 deals written on most recently: every entry Odoo holds, and of
    those the comments and emails as writtenBy 'person'. The views that mean conversation filter on it."""
    recent = post(f"{ODOO}/json/2/mail.message/search_read", {"domain": [["model", "=", "crm.lead"]], "fields": ["res_id"], "order": "id desc", "limit": 200}, "Bearer " + os.environ["ODOO_KEY"])
    ids = sorted({m["res_id"] for m in recent})[:25]
    if not ids:
        return None
    held = odoo("mail.message", ["res_id", "message_type"], False, [["model", "=", "crm.lead"], ["res_id", "in", ids]])
    want = collections.Counter((str(m["res_id"]), "person" if m["message_type"] in ("comment", "email") else "system") for m in held)
    listed = ", ".join(f"'{i}'" for i in ids)
    d = post(APPLIANCE + "/api/v1/admin/kg/execute", {"cypher": f"MATCH (b:OdooBook {{scope: 'all'}})-[:HAS_ANY_LEAD]->(l:OdooLead) WHERE l.id IN [{listed}] "
             "MATCH (l)-[:HAS_MESSAGE]->(n:OdooMessage) RETURN l.id AS deal, n.writtenBy AS writtenBy, size(collect(n.id)) AS entries"}, AUTH)
    got = collections.Counter({(str(r["deal"]), r["writtenBy"]): r["entries"] for r in d.get("rows") or []})
    if d.get("error") or got != want:
        return f"{sum(want.values())} entries on {len(ids)} deals in Odoo ({sum(n for (_, by), n in want.items() if by == 'system')} its own), {sum(got.values())} reached; {str(d.get('error') or dict((want - got) + (got - want)))[:300]}"
    if not any(by == "system" for _, by in want):
        return "no entry of Odoo's own on these deals: the check proves nothing on this book"
    return None


DOORS = (("HAS_COMPANY", "OdooCustomer", "res.partner", [["is_company", "=", True]]), ("HAS_PARTNER", "OdooCustomer", "res.partner", []),
         ("HAS_CUSTOMER", "OdooCustomer", "res.partner", [["customer_rank", ">", 0]]), ("HAS_CONTACT", "OdooContact", "res.partner", [["is_company", "=", False], ["parent_id", "!=", False]]),
         ("HAS_MEETING", "OdooMeeting", "calendar.event", []), ("HAS_ACTIVITY", "OdooActivity", "mail.activity", []))


def archived_doors():
    """Odoo hides an archived record unless asked. Every door asks, and `archived` says which: through each, how many are
    archived and how many are not must be Odoo's own two counts."""
    wrong, away = [], 0
    for door, label, model, domain in DOORS:
        for archived in (False, True):
            want = post(f"{ODOO}/json/2/{model}/search_count", {"domain": domain + [["active", "=", not archived]]}, "Bearer " + os.environ["ODOO_KEY"])
            d = post(APPLIANCE + "/api/v1/admin/kg/execute", {"cypher": f"MATCH (b:OdooBook {{scope: 'all'}})-[:{door}]->(x:{label}) WHERE x.archived = {str(archived).lower()} RETURN count(x) AS n"}, AUTH)
            got = (d.get("rows") or [{}])[0].get("n")
            away += want if archived else 0
            if d.get("error") or got != want:
                wrong.append(f"{door} archived={archived}: Odoo holds {want}, the door gives {got} {str(d.get('error') or '')[:120]}")
        # Asked with no word about archived, the door must still read them: a filter on `archived` is pushed to Odoo as
        # an `active` clause, which shows archived records whatever the door asks, so only an unfiltered read shows a
        # door that hides them.
        want = post(f"{ODOO}/json/2/{model}/search_count", {"domain": domain + [["active", "=", False]]}, "Bearer " + os.environ["ODOO_KEY"])
        d = post(APPLIANCE + "/api/v1/admin/kg/execute", {"cypher": f"MATCH (b:OdooBook {{scope: 'all'}})-[:{door}]->(x:{label}) RETURN sum(CASE WHEN x.archived = true THEN 1 ELSE 0 END) AS n"}, AUTH)
        got = (d.get("rows") or [{}])[0].get("n")
        if d.get("error") or got != want:
            wrong.append(f"{door} unfiltered: Odoo holds {want} archived, the door reads {got} {str(d.get('error') or '')[:120]}")
    return "; ".join(wrong) or None, away


def ask(view, args):
    spec = SPECS[view]
    if re.search(r"\b(synthesize|classify)\(", spec["cypher"]):
        full = {**{k: p.get("default") for k, p in spec.get("params", {}).items()}, **args}
        d = post(APPLIANCE + "/api/v1/admin/kg/execute", {"cypher": without_model(spec["cypher"], full)}, AUTH)
        return d, d.get("rows") or [], d.get("apiCalls"), d.get("durationMs")
    d = post(f"{APPLIANCE}/api/v1/views/{view}/invoke", {"args": args}, AUTH)
    m = d.get("metrics") or {}
    return d, d.get("data") or [], m.get("externalCalls"), m.get("durationMs")


def plain(v, column=""):
    if isinstance(v, bool) or v is None:
        return v
    if isinstance(v, (int, float)):
        return str(v) if column.endswith("Id") else round(float(v), 2)
    if isinstance(v, dict):
        return {k: plain(x, k) for k, x in sorted(v.items())}
    if isinstance(v, list):
        out = [plain(x) for x in v]
        return sorted(out, key=lambda x: x["currency"]) if out and all(isinstance(x, dict) and "currency" in x for x in out) else out
    return v


def difference(want, got):
    """None when the rows are the same, in the same order; else what is wrong, counted and with an example."""
    columns = list(want[0]) if want else []
    absent = [c for c in columns if got and c not in got[0]]
    cols = [c for c in columns if c not in absent]
    w, g = [[plain(r[c], c) for c in cols] for r in want], [[plain(r.get(c), c) for c in cols] for r in got]
    notes = [f"has no column {', '.join(absent)}"] if absent else []
    if w != g:
        key = lambda rows: collections.Counter(json.dumps(r) for r in rows)
        missing, extra = key(w) - key(g), key(g) - key(w)
        if not missing and not extra:
            notes.append("the same rows in another order")
        else:
            shown = lambda c: next(iter(c), "none")[:230]
            notes.append(f"{len(want)} rows expected, {len(got)} given; {sum(missing.values())} expected and not given, e.g. {shown(missing)}; "
                         f"{sum(extra.values())} given and not expected, e.g. {shown(extra)}")
    return "; ".join(notes) or None


# ── Filters no caller can see ──────────────────────────────────────────────────────────────────────────────
# A fixed filter is allowed only where the label or relationship the Cypher already writes says it.
LABEL_SAYS = {("messagesByLead", "model"): "(OdooLead)-[message]: the edge says it is a deal's message",
              ("subsidiariesByParent", "is_company"): "HAS_SUBSIDIARY: a subsidiary is a company"}
HIDES_ARCHIVED = {"leadsSearchRead", "partnersSearchRead", "calendarSearchRead", "activitySearchRead"}
PRODUCERS = {p["name"]: p for p in yaml.safe_load(open(os.path.join(REALM, "producers", "odoo.yml")))}
JOINS = [(t["name"], j) for t in yaml.safe_load(open(os.path.join(REALM, "types", "odoo.yml"))) for j in t.get("virtualJoins", [])]


def fixed_filters(producer):
    spec, found = PRODUCERS[producer], []
    domain = spec["args"].get("domain", [])
    for c in domain:
        if not isinstance(c, list) or c[2] == [] or c[2] == "{keys}" or c[0] == "active" and (c[1] == "in" or "|" in domain):
            continue
        if (producer, c[0]) not in LABEL_SAYS:
            found.append(f"{producer}: {c[0]} {c[1]} {json.dumps(c[2])}")
    if spec["operation"] in HIDES_ARCHIVED and not any(isinstance(c, list) and c[0] == "active" for c in domain):
        found.append(f"{producer}: archived records, which Odoo leaves out unless asked")
    if spec["args"].get("limit") and not spec.get("paging"):
        found.append(f"{producer}: at most {spec['args']['limit']} records, with no paging")
    return found


def labels_of(cypher):
    """Which type each variable is, so HAS_ANY_INVOICE from the book and from a customer are told apart."""
    return dict(re.findall(r"\((\w+):(\w+)", cypher))


def hidden(view):
    cypher, found = SPECS[view]["cypher"], []
    types = labels_of(cypher)
    for a, left_label, arrow_rel, b, right_label in re.findall(r"\((\w+)(?::(\w+))?[^()]*\)-\[:(\w+)[^\]]*\]->\((\w+)(?::(\w+))?", cypher):
        anchor = left_label or types.get(a)
        for target, j in JOINS:
            if j["relationship"] == arrow_rel and j["anchorLabel"] == anchor and target == (right_label or types.get(b)):
                found += [f"{arrow_rel} -> {f}" for f in fixed_filters(j["producer"])]
    return list(dict.fromkeys(found))


# ── What a description may not do ──────────────────────────────────────────────────────────────────────────
CLAIMS = re.compile(r"\bTHE (answer|first|one|only|question|place)\b|(?i:\bthe answer (for|to)\b)")
COVERAGE_WITHIN = 320  # where a model's view of a description may be cut


def overclaims(spec):
    """Told that a view is THE answer, a client stops looking. So no claim of that kind; what is left out comes early;
    and every parameter whose default leaves records out is named, with each value that brings them back or cuts them."""
    said = " ".join(spec["description"].split())
    if claim := CLAIMS.search(said):
        yield f"the description claims too much: '{claim.group()}'; give example questions the view answers as run"
    if not 0 <= said.find("Leaves out") <= COVERAGE_WITHIN:
        yield f"the description has no 'Leaves out' in its first {COVERAGE_WITHIN} characters"
    for p, declared in spec.get("params", {}).items():
        narrows = declared.get("default") not in (None, "", 0, "all")
        if narrows and not re.search(r"\b" + p + r"\b", said):
            yield f"{p} is {json.dumps(declared['default'])} unless asked, which leaves records out, and the description does not name it"
    examples = said.split("E.g. ", 1)
    if len(examples) < 2 or '"' not in examples[1]:
        yield "the description gives no example question (E.g. \"...\")"


def main():
    only = sys.argv[sys.argv.index("--view") + 1] if "--view" in sys.argv else None
    agree = [l for l in DEALS if (status(l) == "open") != (l["active"] and l["probability"] < 100)]
    print(f"Odoo: {len(LEADS)} crm.lead ({', '.join(f'{n} {s}' for s, n in collections.Counter(map(status, DEALS)).most_common())}; "
          f"{len(LEADS) - len(DEALS)} unqualified leads), {len(COMPANIES)} companies, {len(PARTNERS) - len(COMPANIES)} people, {len(INVOICES)} customer invoices, {len(MEETINGS)} meetings")
    nobody = collections.Counter(status(l) for l in DEALS if not l["partner_id"])
    print(f"      deals with no customer, by status: {dict(nobody) or 'none'}; archived without being lost: {sum(status(l) == 'archived' for l in DEALS)}")
    print(f"      won_status against active and under 100%: {len(agree)} deals disagree {[l['id'] for l in agree][:5]}")
    missing = sorted(set(SPECS) ^ set(VIEWS))
    bad, results = len(missing), {}
    if missing:
        print(f"  FAIL views in the realm or here, but not both: {missing}")
    for view, (promise, cases, leaves) in VIEWS.items():
        if only and view != only or view not in SPECS:
            continue
        spec, red, log = SPECS[view], [], []
        for args in cases:
            d, rows, calls, ms = ask(view, args)
            why = None if d.get("status", "SUCCEEDED") == "SUCCEEDED" and not d.get("error") else f"not answered: {json.dumps(d.get('error'))[:200]}"
            why = why or short(d, len(rows)) or difference(promise(**args), rows)
            log.append({"args": args, "ok": not why, "why": why, "rows": len(rows), "calls": calls, "ms": ms})
            if why:
                red.append(f"ROWS   {json.dumps(args)}: {why}")
        said, counts = " ".join(spec["description"].split()), {}
        red += [f"SAID   {why}" for why in overclaims(spec)]
        for label, count, pattern in leaves:
            counts[label] = count({})
            if not re.search(pattern, said, re.I):
                red.append(f"SAID   not told to the caller: {label} ({counts[label]} in this book)")
        red += [f"HIDDEN {h}" for h in hidden(view)]
        bad += bool(red)
        results[view] = {"cases": log, "leavesOut": counts, "red": red}
        print(f"  {'FAIL' if red else 'ok  '} {view}: {sum(c['ok'] for c in log)} of {len(log)} askings exact; "
              + ", ".join(f"{n} {k}" for k, n in counts.items()))
        for r in red:
            print("         " + r)
    if not only:
        why = chatter_door()
        bad += bool(why)
        print(f"  {'FAIL' if why else 'ok  '} the chatter door: every entry is reached, and writtenBy tells a person's from Odoo's own" + (f"\n         ROWS   {why}" if why else ""))
    if not only:
        why = name_finder()
        bad += bool(why)
        print(f"  {'FAIL' if why else 'ok  '} the name finder: an exact name, a missing one and a shortened one each answer in words, and near names come only with similar: true" + (f"\n         ROWS   {why}" if why else ""))
    if not only:
        why, away = archived_doors()
        bad += bool(why)
        print(f"  {'FAIL' if why else 'ok  '} archived records: six doors reach them and `archived` tells them apart ({away} archived across the doors)" + (f"\n         ROWS   {why}" if why else ""))
    if "--json" in sys.argv:
        json.dump(results, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
    print(f"{len(results) - sum(bool(r['red']) for r in results.values())} of {len(results)} views say what they cover and cover what they say")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
