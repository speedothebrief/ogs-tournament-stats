#!/bin/sh
# Quick checks against a local /ogs-stats/ proxy (default http://localhost:8080).
# Usage: ./deploy/test-ogs-stats-proxy.sh [base]
set -eu
BASE="${1:-http://localhost:8080}"
fail=0
say() { printf '%s\n' "$*"; }
ok() { say "OK  $*"; }
bad() { say "FAIL  $*"; fail=1; }

redir=$(curl -sS -o /dev/null -D - --max-time 10 "$BASE/ogs-stats" || true)
code=$(printf '%s' "$redir" | awk 'BEGIN{c=0} /^HTTP/{c=$2} END{print c}')
loc=$(printf '%s' "$redir" | awk 'tolower($1)=="location:"{print $2; exit}' | tr -d '\r')
# Apache 2.4 turns the relative target into an absolute URL, so accept either form.
case "$loc" in */ogs-stats/) loc_ok=1 ;; *) loc_ok=0 ;; esac
if [ "$code" = "301" ] && [ "$loc_ok" = "1" ]; then
  ok "GET /ogs-stats → 301 Location: $loc"
else
  bad "GET /ogs-stats expected 301 to /ogs-stats/ (got $code $loc)"
fi

health=$(curl -sS --max-time 10 "$BASE/ogs-stats/api/health" || true)
case "$health" in
  *'"ok":true'*|*'\"ok\": true'*) ok "GET /ogs-stats/api/health → $health" ;;
  *) bad "GET /ogs-stats/api/health expected {\"ok\":true} (got $health)" ;;
esac

html=$(curl -sS -o /tmp/ogs-stats-page.html -w '%{http_code} %{content_type}' --max-time 10 "$BASE/ogs-stats/" || true)
case "$html" in
  200\ *html*) ok "GET /ogs-stats/ → $html" ;;
  *) bad "GET /ogs-stats/ expected 200 text/html (got $html)" ;;
esac

# Live-progress stream: confirm the SSE content type and a first event, then stop.
# The stream stays open on purpose; a short timeout is how we stop after the first events.
sse=$(curl -sS -D - -o /tmp/ogs-stats-sse.body --max-time 3 \
  -H 'Accept: text/event-stream' "$BASE/ogs-stats/api/tournaments/1/events" 2>/dev/null || true)
ctype=$(printf '%s' "$sse" | awk 'tolower($1)=="content-type:"{print $2; exit}' | tr -d '\r')
accel=$(printf '%s' "$sse" | awk 'tolower($1)=="x-accel-buffering:"{print $2; exit}' | tr -d '\r')
body=$(cat /tmp/ogs-stats-sse.body 2>/dev/null || true)
case "$ctype" in
  *event-stream*)
    if printf '%s' "$body" | grep -q 'data:'; then
      ok "SSE /ogs-stats/api/tournaments/1/events → $ctype (X-Accel-Buffering=${accel:-unset})"
    else
      bad "SSE headers look right ($ctype) but no data arrived in 3s"
    fi
    ;;
  *) bad "SSE expected text/event-stream (got $ctype)" ;;
esac

if [ "$fail" -ne 0 ]; then
  say "Some checks failed."
  exit 1
fi
say "All checks passed. Open $BASE/ogs-stats/ and load a tournament to watch progress in the page."
