#!/usr/bin/env bash
# End-to-end API check. Start the server first:  java Server.java
B=${1:-http://localhost:3000}
j() { curl -s -X "$1" "$B$2" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} ${4:+-d "$4"}; }
f() { grep -o "\"$1\":\"[^\"]*\"" <<<"$2" | head -1 | cut -d'"' -f4; }
chk() { [[ "$2" == *"$3"* ]] && echo "ok: $1" || { echo "FAIL: $1 -> $2"; exit 1; }; }
S=$RANDOM
A=$(j POST /api/register "" "{\"name\":\"Asha\",\"email\":\"a$S@x.in\",\"area\":\"Fairlands\",\"password\":\"password1\"}"); TA=$(f token "$A")
Bo=$(j POST /api/register "" "{\"name\":\"Ravi\",\"email\":\"b$S@x.in\",\"area\":\"Fairlands\",\"password\":\"password2\"}"); TB=$(f token "$Bo")
I=$(j POST /api/items "$TA" '{"title":"Cordless drill","category":"Power tools","maxDays":3}'); chk "add item" "$I" '"status":"available"'; IID=$(f id "$I")
R=$(j POST /api/items/$IID/request "$TB" '{"days":2}'); chk "request" "$R" '"status":"pending"'; RID=$(f id "$R")
chk "borrower can't approve" "$(j POST /api/requests/$RID/approve "$TB")" "isn’t possible"
chk "owner approves" "$(j POST /api/requests/$RID/approve "$TA")" '"status":"approved"'
chk "item is on loan" "$(j POST /api/items/$IID/request "$TB" '{}')" "on loan"
chk "owner marks returned" "$(j POST /api/requests/$RID/returned "$TA")" '"status":"returned"'
chk "search" "$(j GET '/api/items?q=drill')" "Cordless drill"
echo "All tests passed"
