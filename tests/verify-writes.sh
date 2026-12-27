#!/bin/sh
# relentless-testing for realm-odoo's WRITE verbs: each one is called through the appliance's
# gateway by its method, as an agent's routine calls it, then reconciled against Odoo directly, then
# undone through Odoo directly so the seeded book is the same afterwards as before. A leg that
# writes and does not undo would leave the next reconciliation measuring this script, not the book.
# The meeting and the change to the deal are held for the owner's approval, which the script gives: sign in as the owner.
#
#   ODOO=http://127.0.0.1:8069 ODOO_KEY=... APPLIANCE=http://127.0.0.1:11043 \
#     AUTH=user:pass sh tests/verify-writes.sh          (or APPLIANCE_TOKEN=... instead of AUTH)
set -e
ODOO="${ODOO:-http://127.0.0.1:8069}"
APPLIANCE="${APPLIANCE:-http://127.0.0.1:4342}"
: "${ODOO_KEY:?set ODOO_KEY}"
if [ -n "$APPLIANCE_TOKEN" ]; then set -- -H "Authorization: Bearer $APPLIANCE_TOKEN"
else : "${AUTH:?set AUTH (user:pass) or APPLIANCE_TOKEN}"; set -- -u "$AUTH"; fi

fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "  ok   $1 = $2"
  else echo "  FAIL $1: expected $2, got $3"; fail=1; fi
}
odoo() { # model method json
  curl -s -X POST "$ODOO/json/2/$1/$2" -H "Authorization: Bearer $ODOO_KEY" -H 'Content-Type: application/json' -d "$3"
}
# A method, through the appliance: only the methods can write. The auth flags are the positional parameters
# set above, passed through after the method and body.
method() { name=$1; body=$2; shift 2
  curl -s -X POST "$APPLIANCE/api/v1/tools/$name" "$@" -H 'Content-Type: application/json' -d "$body"
}
# Approves the request a held call made, and prints Odoo's answer to it.
approve() { req=$1; shift
  curl -s -X POST "$APPLIANCE/api/v1/requests/$req/decision" "$@" -H 'Content-Type: application/json' -d '{"decision":"approve"}' | field "d['request']['result']"
}
field() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

TAG="verify-writes-$(date +%s)"
BEFORE=
# However the script ends: turns down a request of this run still waiting, deletes what carries its tag, and gives the
# deal its title back.
undo() {
  status=$?; trap - EXIT; set +e
  for REQUEST in $(curl -s "$APPLIANCE/api/v1/requests" "$@" | field "*[r['id'] for r in d if r['status'] == 'PENDING' and '$TAG' in r['args']]"); do
    curl -s -X POST "$APPLIANCE/api/v1/requests/$REQUEST/decision" "$@" -H 'Content-Type: application/json' -d '{"decision":"reject","reason":"tests/verify-writes.sh stopped"}' >/dev/null
  done
  for TAGGED in "mail.message body" "mail.activity summary" "calendar.event name"; do
    IDS=$(odoo "${TAGGED% *}" search "{\"domain\":[[\"${TAGGED#* }\",\"ilike\",\"$TAG\"]]}")
    [ "$IDS" = "[]" ] || odoo "${TAGGED% *}" unlink "{\"ids\":$IDS}" >/dev/null
  done
  [ -z "$BEFORE" ] || odoo crm.lead write "{\"ids\":[$LEAD],\"vals\":{\"name\":$BEFORE}}" >/dev/null
  exit $status
}
trap 'undo "$@"' EXIT
trap 'exit 130' INT TERM HUP
PARTNER=$(odoo res.partner search_read '{"domain":[["customer_rank",">",0],["is_company","=",true]],"fields":["id"],"order":"id","limit":1}' | field "d[0]['id']")
LEAD=$(odoo crm.lead search_read '{"domain":[["type","=","opportunity"]],"fields":["id"],"order":"id","limit":1}' | field "d[0]['id']")
echo "== writes against customer $PARTNER and opportunity $LEAD, tagged $TAG =="

echo "-- OdooCustomer.addNote: an internal note"
MSG=$(method OdooCustomer_addNote "{\"self\":{\"id\":\"$PARTNER\"},\"args\":\"$TAG\"}" "$@" | field "d['result']['id']")
ROW=$(odoo mail.message search_read "{\"domain\":[[\"id\",\"=\",$MSG]],\"fields\":[\"res_id\",\"message_type\",\"subtype_id\"]}")
check "note is on the customer" "$PARTNER" "$(echo "$ROW" | field "d[0]['res_id']")"
check "note is a comment" "comment" "$(echo "$ROW" | field "d[0]['message_type']")"
check "note is internal" "Note" "$(echo "$ROW" | field "d[0]['subtype_id'][1]")"
odoo mail.message unlink "{\"ids\":[$MSG]}" >/dev/null

for KIND in partner lead; do
  if [ $KIND = partner ]; then ID=$PARTNER; MODEL=res.partner; TYPE=OdooCustomer; else ID=$LEAD; MODEL=crm.lead; TYPE=OdooLead; fi
  echo "-- $TYPE.scheduleFollowUp: a to-do on the $KIND"
  ACT=$(method ${TYPE}_scheduleFollowUp "{\"self\":{\"id\":\"$ID\"},\"args\":{\"summary\":\"$TAG\",\"due\":\"2030-01-15\"}}" "$@" | field "d['result']['id']")
  ROW=$(odoo mail.activity search_read "{\"domain\":[[\"id\",\"=\",$ACT]],\"fields\":[\"res_model\",\"res_id\",\"summary\",\"date_deadline\"]}")
  check "activity is on the $KIND" "$MODEL:$ID" "$(echo "$ROW" | field "d[0]['res_model']+':'+str(d[0]['res_id'])")"
  check "activity is due when asked" "2030-01-15" "$(echo "$ROW" | field "d[0]['date_deadline']")"
  odoo mail.activity unlink "{\"ids\":[$ACT]}" >/dev/null
done

echo "-- OdooCustomer.bookCall: a call booked with the customer, invitations suppressed"
REQUEST=$(method OdooCustomer_bookCall "{\"self\":{\"id\":\"$PARTNER\"},\"args\":{\"title\":\"$TAG\",\"start\":\"2030-01-15T15:00:00\"}}" "$@" | field "d['result']['request']")
WAITING=$(odoo calendar.event search_count "{\"domain\":[[\"name\",\"=\",\"$TAG\"]]}")
check "nothing is booked before the owner approves" "0" "$WAITING"
EVT=$(approve "$REQUEST" "$@" | field "d[0]")
BOOKED=$(odoo calendar.event search_count "{\"domain\":[[\"name\",\"=\",\"$TAG\"]]}")
check "it is booked once" "1" "$BOOKED"
ROW=$(odoo calendar.event search_read "{\"domain\":[[\"id\",\"=\",$EVT]],\"fields\":[\"name\",\"start\",\"partner_ids\"]}")
check "event starts when asked" "2030-01-15 15:00:00" "$(echo "$ROW" | field "d[0]['start']")"
check "customer is an attendee" "True" "$(echo "$ROW" | field "$PARTNER in d[0]['partner_ids']")"
SENT=$(odoo mail.mail search_count "{\"domain\":[[\"subject\",\"ilike\",\"$TAG\"]]}")
check "no invitation was queued" "0" "$SENT"
odoo calendar.event unlink "{\"ids\":[$EVT]}" >/dev/null

echo "-- OdooLead.update: an overwrite, put back afterwards"
# The title, as JSON. With the tag in it each run is a request of its own: Worlds answers a repeat with what became of the first.
title() { odoo crm.lead search_read "{\"domain\":[[\"id\",\"=\",$LEAD]],\"fields\":[\"name\"]}" | field "json.dumps(d[0]['name'])"; }
BEFORE=$(title)
NEW=$(printf '%s' "$BEFORE" | field "json.dumps(d + ' $TAG')")
REQUEST=$(method OdooLead_update "{\"self\":{\"id\":\"$LEAD\"},\"args\":{\"name\":$NEW}}" "$@" | field "d['result']['request']")
WAITING=$(title)
check "nothing is changed before the owner approves" "$BEFORE" "$WAITING"
OK=$(approve "$REQUEST" "$@")
check "write reported success" "true" "$OK"
AFTER=$(title)
check "deal carries the written value" "$NEW" "$AFTER"
odoo crm.lead write "{\"ids\":[$LEAD],\"vals\":{\"name\":$BEFORE}}" >/dev/null
RESTORED=$(title)
check "deal is back as it was" "$BEFORE" "$RESTORED"

echo "-- nothing tagged is left behind"
N1=$(odoo mail.message search_count "{\"domain\":[[\"body\",\"ilike\",\"$TAG\"]]}")
N2=$(odoo mail.activity search_count "{\"domain\":[[\"summary\",\"=\",\"$TAG\"]]}")
N3=$(odoo calendar.event search_count "{\"domain\":[[\"name\",\"=\",\"$TAG\"]]}")
LEFT=$((N1 + N2 + N3))
check "records left by this run" "0" "$LEFT"

exit $fail
