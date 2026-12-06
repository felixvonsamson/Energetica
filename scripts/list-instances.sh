#!/bin/bash
set -euo pipefail

# shellcheck source=lib/run-units.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/run-units.sh"

# Energetica — list the game instances on a server.
#
#   ./scripts/list-instances.sh --server <ssh-host>
#
# Canonical source of truth is systemd (energetica-*.service), NOT filesystem globbing of
# /var/www/energetica-* (which would wrongly include the landing dir). The landing site is
# static and has no service, so it never appears here. Port comes from the instance's
# EnvironmentFile, /etc/energetica/{slug}/instance.env — a plain read, no sudo, because the
# deploy user is in the energetica group (#1072). See
# docs/architecture/static-serving-and-deployment.md § Instance discovery.

REMOTE_HOST="${DEPLOY_HOST:-}"
# Never varied across this server's history — hardcoded rather than a configurable
# parameter (YAGNI); the OS account named "deploy" must already exist.
readonly REMOTE_USER="deploy"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --server) REMOTE_HOST="$2"; shift 2 ;;
        *) echo "Unknown option: $1"; exit 1 ;;
    esac
done

[ -n "$REMOTE_HOST" ] || { echo "--server is required (or set DEPLOY_HOST)" >&2; exit 1; }
SSH="${REMOTE_USER}@${REMOTE_HOST}"

# Remote: report slug/port/status/active/enabled for every run. scripts/lib/run-units.sh lists the
# runs (dropping the server-wide units) and decides whether each has ended, the same answer
# deployed-versions.sh and deploy-instance.sh get. STATUS is "up", "ended" (the reaper stopped and
# disabled it, which is expected) or "DOWN" (it should be up and is not).
REMOTE_SCRIPT="$RUN_UNITS_REMOTE"'
for slug in $(run_slugs); do
    unit="energetica-$slug.service"
    state=$(systemctl is-active "$unit" 2>/dev/null || true)
    enabled=$(systemctl is-enabled "$unit" 2>/dev/null || true)
    if [ "$(run_state "$slug")" = ended ]; then status=ended
    elif [ "$state" = active ]; then status=up
    else status=DOWN
    fi
    # No instance.env means an instance provisioned before the port moved there, so the miss
    # is routine and `|| true` says so on the line rather than relying on this snippet
    # happening to run without `set -e`.
    port=$(sed -n "s/^ENERGETICA_PORT=//p" "/etc/energetica/$slug/instance.env" 2>/dev/null | head -1 || true)
    # Such pre-migration units still carry a literal --port. systemctl reports ExecStart
    # unexpanded, so for a migrated instance this matches nothing and leaves the port unknown
    # rather than wrong.
    [ -n "$port" ] || port=$(systemctl show -p ExecStart --value "$unit" 2>/dev/null | grep -oE -- "--port [0-9]+" | awk "{print \$2}" | head -1 || true)
    echo "$slug|${port:-?}|$status|${state:-unknown}|${enabled:-unknown}"
done
'

ROWS=$(ssh "$SSH" "$REMOTE_SCRIPT")
if [ -z "$ROWS" ]; then
    echo "No energetica-*.service units found on $SSH."
    exit 0
fi

{ echo "INSTANCE|PORT|STATUS|ACTIVE|ENABLED"; echo "$ROWS"; } | column -t -s '|'
