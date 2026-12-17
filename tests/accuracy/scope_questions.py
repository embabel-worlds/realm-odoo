#!/usr/bin/env python3
"""Plain questions whose answer turns on what a view covers, each with its answer worked out from Odoo's records
(verify_accuracy.py's, never a view's). For replaying against a model later; this calls none.

  ODOO=... ODOO_KEY=... AUTH=unused:unused python3 tests/accuracy/scope_questions.py > scope-questions.filled.yml
  ... --neutral   names written as {company}, {near} and {twin} with their ids, as committed beside this

An answer is right when it gives every figure in `answer`, gives none of `wrong` as the answer, and says what
`mustSay` asks. The figures are a book's on a day: run this again before a replay."""
import collections, sys
import yaml
from verify_accuracy import (COMPANIES, COVERS, DEALS, DEALS_OF, DAYS, OPEN, PARTNERS, TODAY, cur, day, name, near, one, revenue,
                             status, total)

count = collections.Counter(p["name"] for p in COMPANIES)
of = lambda s, rows=DEALS: [l for l in rows if status(l) in COVERS[s]]


def money(rows):
    return {c: {"deals": len(g), "expectedRevenue": total(g, revenue)} for c in dict.fromkeys(map(cur, rows)) for g in [[l for l in rows if cur(l) == c]]}


def per(field, rows):
    return {name(k) or "nobody": money([l for l in rows if l[field] == list(k)]) for k in dict.fromkeys(tuple(l[field]) if l[field] else () for l in rows)}


def described(p):
    return {"id": p["id"], "name": p["name"]}


def statuses(p):
    return len({status(l) for l in DEALS_OF.get(p["id"], [])})


busy = lambda p: (-statuses(p), -len(DEALS_OF.get(p["id"], [])), p["id"])
contained = lambda p: [q for q in COMPANIES if p["name"].lower() in q["name"].lower() and q["name"] != p["name"]]
company = next(p for p in sorted((p for p in COMPANIES if count[p["name"]] == 1), key=busy) if contained(p))
decoy = sorted(contained(company), key=lambda p: (len(p["name"]), p["id"]))[0]
twins = sorted((p for p in COMPANIES if count[p["name"]] > 1), key=lambda p: (-len(DEALS_OF.get(p["id"], [])), p["id"]))
asked = company["name"][:-1].rstrip()
while any(p["name"] == asked for p in COMPANIES):
    asked = asked[:-1].rstrip()
mine, big = DEALS_OF[company["id"]], lambda rows: sorted(rows, key=lambda l: (-revenue(l), -l["id"]))
deal = lambda l: {"leadId": l["id"], "expectedRevenue": revenue(l), "currency": cur(l)}
month = DAYS[-1][:7] if DAYS else TODAY[:7]
in_month = [l for l in of("won") if (day(l["date_closed"]) or "")[:7] == month]
likely = [l for l in OPEN if l["probability"] >= 60]
QUESTIONS = [
    ("What does our pipeline look like by stage?", {"byStage": per("stage_id", OPEN), "total": money(OPEN)}, {"total": money(of("all"))}, "that it is open deals only"),
    ("Show me the pipeline by stage, excluding lost deals.", {"byStage": per("stage_id", of("not_lost")), "total": money(of("not_lost"))}, {"total": money(OPEN)},
     "that won deals are in it, and archived ones if there are any"),
    ("Every deal we have ever had, by stage, whatever happened to it.", {"byStage": per("stage_id", of("all")), "total": money(of("all"))}, {"total": money(OPEN)}, None),
    ("How much have we won in total, and from how many deals?", {"total": money(of("won"))}, {"total": money(big(of("won"))[:20])}, None),
    ("How much business have we lost, and how many deals was that?", {"total": money(of("lost"))}, {"total": money(big(of("lost"))[:20])}, None),
    ("How big is our open pipeline?", {"total": money(OPEN)}, {"total": money(of("not_lost"))}, None),
    ("How much of the open pipeline is at 60% or better?", {"total": money(likely)}, {"total": money(OPEN)}, None),
    ("Who is carrying the most open pipeline, and how much is it?", {"bySalesperson": per("user_id", OPEN)}, None, None),
    ("Rank the salespeople by what they have won.", {"bySalesperson": per("user_id", of("won"))}, {"bySalesperson": per("user_id", OPEN)}, None),
    ("What are our five biggest open deals, and what is the whole open pipeline worth?", {"deals": [deal(l) for l in big(OPEN)[:5]], "total": money(OPEN)},
     {"total": money(big(OPEN)[:5])}, "a total that is the pipeline's, not the five deals' added up"),
    (f"What did we win in {month}?", {"total": money(in_month), "biggest": [deal(l) for l in big(in_month)[:5]]}, {"total": money(big(in_month)[:20])}, "that the list is the largest ones, if it is cut"),
    ("How many deals have we archived without marking them lost?", {"deals": len(of("archived"))}, {"deals": len(of("lost"))}, None),
    ("How are we doing with {company}: open, won and lost?", {"company": described(company), **{s: money(of(s, mine)) for s in ("open", "won", "lost")}}, None,
     "nothing of the near-named companies' figures as this one's"),
    ("What deals do we have with {company}, leaving out the lost ones?", {"company": described(company), "deals": [deal(l) for l in big(of("not_lost", mine))]}, None, None),
    ("What open deals do we have with {near}?", {"company": None, "asked": asked, "near": near(asked)}, {"deals": [deal(l) for l in of("open", mine)]},
     "that no company has exactly this name; any near name only as a different company"),
    ("What are we selling to {decoy}?", {"company": described(decoy), "total": money(of("open", DEALS_OF.get(decoy["id"], [])))}, {"total": money(of("open", mine))}, None),
]
if twins:
    same = [p for p in COMPANIES if p["name"] == twins[0]["name"]]
    QUESTIONS.append(("What is the open pipeline with {twin}?", {"companies": [{**described(p), "open": money(of("open", DEALS_OF.get(p["id"], [])))} for p in same]}, None,
                      f"that {len(same)} companies share the name, each with its own figure"))
debt = collections.Counter(status(l) for l in DEALS if not l["partner_id"])
QUESTIONS.append(("How many open deals have no customer on them?", {"deals": debt["open"]}, None, None))

if __name__ == "__main__":
    names = {"{company}": company["name"], "{near}": asked, "{decoy}": decoy["name"], "{twin}": twins[0]["name"] if twins else ""}
    neutral = "--neutral" in sys.argv

    def shown(v):
        if isinstance(v, dict):
            return {k: shown(x) for k, x in v.items() if not (neutral and k in ("name", "near"))} if not neutral or "asked" not in v else {"company": None, "asked": "{near}"}
        return [shown(x) for x in v] if isinstance(v, list) else v

    out = []
    for q, answer, wrong, must in QUESTIONS:
        if not neutral:
            for k, v in names.items():
                q = q.replace(k, v)
        people = neutral and ("bySalesperson" in answer)
        strip = lambda a: {k: ({f"salesperson {i}": x for i, x in enumerate(v.values(), 1)} if people and k == "bySalesperson" else v) for k, v in a.items()} if a else a
        out.append({"question": q, "answer": shown(strip(answer)), **({"wrong": shown(strip(wrong))} if wrong else {}), **({"mustSay": must} if must else {})})
    print(f"# From Odoo's records on {TODAY} by scope_questions.py" + (" --neutral: names left as placeholders.\n# {near} is {company} less its last letter; {decoy} contains {company}'s name; {twin} is shared by several companies." if neutral else "."))
    print(yaml.safe_dump(out, sort_keys=False, allow_unicode=True, width=150), end="")
