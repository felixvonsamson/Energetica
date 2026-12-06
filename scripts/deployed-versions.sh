#!/bin/bash
set -euo pipefail

# shellcheck source=lib/run-units.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/run-units.sh"

# Energetica — show the deployed version of the landing, the lobby and every instance on a
# server, and how each compares to a reference commit (default: origin/main).
#
#   ./scripts/deployed-versions.sh --server <ssh-host> --domain <apex> [--ref <git-ref>]
#
# Reads each component's public /healthz (added for the lobby in the same change that added
# this script) and prints its stamped backend commit, frontend commit, dirty flags, and a
# BEHIND / up-to-date / dirty verdict against the reference. The landing has no backend, so
# its build-info.json is fetched from the apex instead. The lobby service has no public URL,
# so its healthz is read over its socket on the server (see probe_lobby_service). Instances are
# enumerated from systemd by scripts/lib/run-units.sh, as list-instances.sh does. A run the reaper
# has ended is shown as ENDED without probing it, so UNREACHABLE means a run that should be up
# is not.
#
# This is a read-only diagnostic — it deploys nothing. Requires git (locally) and jq.

REMOTE_HOST="${DEPLOY_HOST:-}"
# Never varied across this server's history — hardcoded rather than a configurable
# parameter (YAGNI); the OS account named "deploy" must already exist.
readonly REMOTE_USER="deploy"
DOMAIN="${DEPLOY_DOMAIN:-}"
REF="origin/main"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --server) REMOTE_HOST="$2"; shift 2 ;;
        --domain) DOMAIN="$2"; shift 2 ;;
        --ref) REF="$2"; shift 2 ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

[ -n "$REMOTE_HOST" ] || { echo "--server is required (or set DEPLOY_HOST)" >&2; exit 1; }
[ -n "$DOMAIN" ]      || { echo "--domain is required (or set DEPLOY_DOMAIN)" >&2; exit 1; }
command -v jq  >/dev/null || { echo "jq is required (used to parse /healthz)." >&2; exit 1; }
command -v git >/dev/null || { echo "git is required (used to resolve the reference commit)." >&2; exit 1; }

SSH="${REMOTE_USER}@${REMOTE_HOST}"

# Reference commit to compare against. Short to 9 chars to match the stamp (git --short=9 /
# version.py's commit[:9]). A missing ref (e.g. origin/main not fetched) is fatal: comparing
# against nothing would silently call every deploy "unknown".
REF_FULL=$(git rev-parse "$REF" 2>/dev/null) || { echo "Cannot resolve git ref '$REF' — fetch it first (e.g. 'git fetch origin main')." >&2; exit 1; }
REF_SHORT=${REF_FULL:0:9}
echo "Reference: $REF = $REF_SHORT"
echo

# Enumerate the runs and their state ("<slug> live" or "<slug> ended") from systemd, the same list
# list-instances.sh and deploy-instance.sh use. A failed ssh leaves it empty, and the landing and
# lobby rows still print.
RUNS=$(list_runs "$SSH" || true)

# Classify a deployed backend commit against the reference by git ancestry, so a deploy that is
# ahead of or diverged from the reference is not mislabelled "behind". Needs the commit object
# present locally; a deploy built from an unfetched commit is reported "differs?" rather than
# guessed. Callers handle the unknown/dirty cases before this runs.
classify() {
    local commit="$1"
    [ "$commit" = "$REF_FULL" ] && { echo "up-to-date"; return; }
    git cat-file -e "${commit}^{commit}" 2>/dev/null || { echo "differs?"; return; }
    git merge-base --is-ancestor "$commit" "$REF_FULL" 2>/dev/null && { echo "BEHIND"; return; }
    git merge-base --is-ancestor "$REF_FULL" "$commit" 2>/dev/null && { echo "ahead"; return; }
    echo "DIVERGED"
}

# The VS-REF verdict for a stamped commit. Precedence: no stamp > dirty > ancestry (behind /
# ahead / diverged / up-to-date). "dirty" wins over the ancestry verdict because a dirty deploy's
# commit is not fully trustworthy in the first place. Callers handle "unreachable" first.
#   verdict_for <full-commit-or-empty> <dirty: true|false>
verdict_for() {
    local commit="$1" dirty="$2"
    if [ -z "$commit" ]; then
        echo "no-stamp"
    elif [ "$dirty" = "true" ]; then
        echo "DIRTY"
    else
        classify "$commit"
    fi
}

# One /healthz probe → one table row. Either half being dirty makes the row DIRTY.
probe() {
    local label="$1" url="$2"
    local body be_full be fe be_dirty fe_dirty verdict
    body=$(curl -fsS --max-time 8 "$url/healthz" 2>/dev/null || true)
    if [ -z "$body" ]; then
        echo "$label|$url|unreachable|-|UNREACHABLE"; return
    fi
    be_full=$(echo "$body" | jq -r '.version.backend.commit // ""' 2>/dev/null || echo "")
    be=$(echo "$body" | jq -r '.version.backend.commit_short // "?"' 2>/dev/null || echo "?")
    fe=$(echo "$body" | jq -r '.version.frontend.commit_short // "?"' 2>/dev/null || echo "?")
    be_dirty=$(echo "$body" | jq -r '.version.backend.dirty // false' 2>/dev/null || echo false)
    fe_dirty=$(echo "$body" | jq -r '.version.frontend.dirty // false' 2>/dev/null || echo false)
    [ "$be_dirty" = "true" ] && be="$be*"
    [ "$fe_dirty" = "true" ] && fe="$fe*"

    local dirty=false
    if [ "$be_dirty" = "true" ] || [ "$fe_dirty" = "true" ]; then dirty=true; fi
    verdict=$(verdict_for "$be_full" "$dirty")
    echo "$label|$url|$be|$fe|$verdict"
}

# The landing is pure static, so it has no /healthz and no backend half: its only stamp is the
# build-info.json the vite build writes into the bundle. The apex's FallbackResource answers a
# missing file with index.html (HTTP 200), so a landing built before the stamp existed returns
# HTML here; jq fails to parse it and the row reads "no-stamp".
probe_landing() {
    local url="$1"
    local body fe_full fe fe_dirty verdict
    body=$(curl -fsS --max-time 8 "$url/build-info.json" 2>/dev/null || true)
    if [ -z "$body" ]; then
        echo "landing|$url|-|unreachable|UNREACHABLE"; return
    fi
    fe_full=$(echo "$body" | jq -r '.commit // ""' 2>/dev/null || echo "")
    fe=$(echo "$body" | jq -r '.commit_short // "?"' 2>/dev/null || echo "?")
    fe_dirty=$(echo "$body" | jq -r '.dirty // false' 2>/dev/null || echo false)
    [ "$fe_dirty" = "true" ] && fe="$fe*"

    verdict=$(verdict_for "$fe_full" "$fe_dirty")
    echo "landing|$url|-|$fe|$verdict"
}

# The lobby service has no public URL: it listens only on a Unix socket, which the deploy user may
# reach as a member of the energetica group. Its healthz reports the lobby.db schema version but
# no commit, so the commit comes from the stamp of the lobby checkout it runs from, the same file
# the lobby backend reports. The schema version is printed below the table rather than in a column
# of its own, since no other row has one. Both are read here, outside the piped block below,
# because that block runs in a subshell and could not hand LOBBY_SERVICE_NOTE back.
LOBBY_SERVICE_SOCKET=/run/energetica/lobby-service.sock
LOBBY_SERVICE_HEALTH=$(ssh "$SSH" "curl -fsS --max-time 8 --unix-socket $LOBBY_SERVICE_SOCKET http://lobby-service/internal/v1/healthz" 2>/dev/null || true)
LOBBY_SERVICE_STAMP=$(ssh "$SSH" "cat /var/www/energetica-lobby/DEPLOYED_VERSION.json" 2>/dev/null || true)
LOBBY_SERVICE_NOTE="lobby-service: unreachable, lobby.db schema version unknown."
if [ -n "$LOBBY_SERVICE_HEALTH" ]; then
    lobby_service_schema=$(echo "$LOBBY_SERVICE_HEALTH" | jq -r '.schema_version // "?"' 2>/dev/null || echo "?")
    lobby_service_api=$(echo "$LOBBY_SERVICE_HEALTH" | jq -r '(.api_versions // []) | join(",")' 2>/dev/null || echo "?")
    LOBBY_SERVICE_NOTE="lobby-service: lobby.db schema version $lobby_service_schema, API ${lobby_service_api:-?}."
fi

probe_lobby_service() {
    local url="unix:$LOBBY_SERVICE_SOCKET"
    local be_full be be_dirty verdict
    if [ -z "$LOBBY_SERVICE_HEALTH" ]; then
        echo "lobby-service|$url|unreachable|-|UNREACHABLE"; return
    fi
    be_full=$(echo "$LOBBY_SERVICE_STAMP" | jq -r '.commit // ""' 2>/dev/null || echo "")
    be=$(echo "$LOBBY_SERVICE_STAMP" | jq -r '.commit_short // "?"' 2>/dev/null || echo "?")
    be_dirty=$(echo "$LOBBY_SERVICE_STAMP" | jq -r '.dirty // false' 2>/dev/null || echo false)
    [ "$be_dirty" = "true" ] && be="$be*"

    verdict=$(verdict_for "$be_full" "$be_dirty")
    echo "lobby-service|$url|$be|-|$verdict"
}

{
    echo "COMPONENT|URL|BACKEND|FRONTEND|VS-REF"
    probe_landing "https://$DOMAIN"
    probe "lobby" "https://lobby.$DOMAIN"
    probe_lobby_service
    while read -r slug state; do
        [ -n "$slug" ] || continue
        if [ "$state" = "ended" ]; then
            echo "$slug|https://$slug.$DOMAIN|-|-|ENDED"
        else
            probe "$slug" "https://$slug.$DOMAIN"
        fi
    done <<< "$RUNS"
} | column -t -s '|'

echo
echo "$LOBBY_SERVICE_NOTE"
echo "* = built/deployed from a tree with uncommitted changes (commit is not the whole truth)."
echo "VS-REF: up-to-date | BEHIND | ahead | DIVERGED (vs $REF); differs? = commit not fetched locally."
echo "ENDED = the reaper stopped and disabled the run, so it was not probed. UNREACHABLE = should be up, is not."
