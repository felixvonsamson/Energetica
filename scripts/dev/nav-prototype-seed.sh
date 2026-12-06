#!/bin/bash
# PROTOTYPE (#1458) — throwaway, lives only on the proto/1458-nav-tabs branch.
#
# Sets up a local Workshop Run played to Round 2's Investment phase, so the
# navigation prototype has data to show. Run from the repo root:
#
#   bash scripts/dev/nav-prototype-seed.sh
#
# The script writes the Run's instance.json, then waits for you to start the
# workshop stack in another terminal with the command it prints. Once the stack
# answers, it creates the accounts prof, alice and bob (passwords prof1234,
# alice1234, bob1234), buys plants, settles all of Round 1 and opens Round 2.
# Then log in as alice on http://localhost:5174 and open
# http://localhost:5173/app/nav-prototype
#
# It needs a fresh Run: to start over, stop the stack and run `bun run rm-instance`.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

SLUG=workshop-demo
CONFIG_DIR="$PWD/.energetica-dev/etc"
SOCKET=.energetica-dev/lobby-service.sock
API=localhost:8000/api/v1/workshop

mkdir -p "$CONFIG_DIR/$SLUG"
echo '{"name": "Workshop demo", "advertised": false, "starts_at": "2026-03-01T00:00:00Z", "run": {"mode": "workshop"}}' \
    >"$CONFIG_DIR/$SLUG/instance.json"

if ! curl -sf localhost:8000/healthz | grep -q '"workshop"'; then
    echo "Start the workshop stack in another terminal:"
    echo
    echo "    ENERGETICA_INSTANCE_CONFIG_DIR=$CONFIG_DIR ENERGETICA_INSTANCE_SLUG=$SLUG bun run dev:workshop"
    echo
    echo "Waiting for it to answer…"
    until curl -sf localhost:8000/healthz | grep -q '"workshop"'; do sleep 1; done
fi
until [ -S "$SOCKET" ]; do sleep 0.5; done

echo "→ accounts"
for name in prof alice bob; do # a 409 means the account already exists
    curl -s -o /dev/null --unix-socket "$SOCKET" -H 'Content-Type: application/json' \
        -d "{\"username\": \"$name\", \"password\": \"${name}1234\"}" http://lobby-service/internal/v1/accounts
done
.venv/bin/python scripts/lobby/grant-facilitator.py --username prof --slug "$SLUG" --socket "$SOCKET"
.venv/bin/python scripts/lobby/whitelist-run.py "$SLUG" add alice bob --socket "$SOCKET"

for user in prof alice bob; do
    COOKIE_JAR=.energetica-dev/$user.txt bash scripts/dev-login.sh "$user" "${user}1234" >/dev/null
    curl -s -o /dev/null -b .energetica-dev/$user.txt -X POST "$API:enter"
done

checkpoint() { .venv/bin/python -c 'import json, sys; print(json.load(sys.stdin).get("checkpoint", "busy"))'; }
advance() { curl -s -b .energetica-dev/prof.txt -X POST "$API/session:advance"; }
buy() { curl -s -o /dev/null -b ".energetica-dev/$1.txt" -X POST "$API/selection" -H 'Content-Type: application/json' -d "{\"facility\": \"$2\"}"; }

state=$(curl -s -b .energetica-dev/prof.txt "$API/session" | checkpoint)
if [ "$state" != "{'kind': 'not_started'}" ]; then
    echo "The Run has already started ($state). Stop the stack, run 'bun run rm-instance', and try again." >&2
    exit 1
fi

echo "→ Round 1 investment"
advance >/dev/null
for facility in gas_burner gas_burner gas_burner gas_burner onshore_wind_turbine; do buy alice $facility; done
for facility in gas_burner gas_burner gas_burner gas_burner coal_burner; do buy bob $facility; done
advance >/dev/null # closes the Investment phase
sleep 2
advance >/dev/null # spring's window opens

for _ in 1 2 3 4; do
    period=$(curl -s -b .energetica-dev/prof.txt "$API/session" | checkpoint)
    advance >/dev/null # closes the window; the period is simulated
    for _ in $(seq 240); do
        now=$(advance | checkpoint)
        if [ "$now" != "$period" ] && [ "$now" != busy ]; then break; fi
        sleep 0.5
    done
    echo "→ settled $period"
done

curl -s -o /dev/null -b .energetica-dev/prof.txt -X PUT "$API/timers" -H 'Content-Type: application/json' \
    -d '{"investment_minutes": 60, "price_setting_minutes": 60}'
advance >/dev/null # Round 2's Investment phase
echo "Done: $(curl -s -b .energetica-dev/prof.txt "$API/session" | checkpoint)"
echo "Log in as alice / alice1234 on http://localhost:5174, then open http://localhost:5173/app/nav-prototype"
