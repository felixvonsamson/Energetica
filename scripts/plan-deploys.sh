#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-units.sh
source "$SCRIPT_DIR/lib/run-units.sh"
# shellcheck source=lib/deploy-plan.sh
source "$SCRIPT_DIR/lib/deploy-plan.sh"

# Energetica — work out what deploying a commit to a server would do, part by part. Deploys nothing.
#
#   ./scripts/plan-deploys.sh --server <ssh-host> --domain <apex> [--target <git-ref>] [--json]
#
# This is the planner that CD runs on every merge to main (see "Planning a deploy" in
# docs/backend/deployment.md). It reads the commit each part is running from the same stamps
# deployed-versions.sh reads: /healthz for the lobby and for every run listed by
# scripts/lib/run-units.sh, and build-info.json for the landing. Then it decides each part with
# scripts/lib/deploy-plan.sh, which explains the outcomes. In short, a part deploys only when the
# target is ahead of what it runs and the part's build inputs changed.
#
# It prints the decision for every part, then the deploy commands in the order to run them: the
# lobby first, then the runs, then the landing. A component whose two parts both deploy gets one
# command. One with a single changed part gets --backend-only or --frontend-only. The commands leave
# out --server, --domain and --yes, which the caller adds. The deploy scripts build whatever is
# checked out, not the target, so run the commands from a clean checkout of the target.
#
# --json prints the same plan as JSON on stdout, for the CD workflow:
#   { "target": {"ref", "commit"},
#     "parts":   [{"component", "kind", "part", "app", "running", "action", "reason"}, ...],
#     "deploys": [{"component", "kind", "command": [...]}, ...] }
# kind is "lobby", "run" or "landing". action is "deploy" or "skip".
#
# The target must be in the local history, which must not be shallow: a shallow clone cannot tell
# whether the running commit is an ancestor of the target. Requires git, jq and curl, and ssh access
# as the deploy user to list the runs.

REMOTE_HOST="${DEPLOY_HOST:-}"
# Never varied across this server's history — hardcoded rather than a configurable
# parameter (YAGNI); the OS account named "deploy" must already exist.
readonly REMOTE_USER="deploy"
DOMAIN="${DEPLOY_DOMAIN:-}"
TARGET_REF="origin/main"
JSON=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --server) REMOTE_HOST="$2"; shift 2 ;;
        --domain) DOMAIN="$2"; shift 2 ;;
        --target) TARGET_REF="$2"; shift 2 ;;
        --json) JSON=true; shift ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

[ -n "$REMOTE_HOST" ] || { echo "--server is required (or set DEPLOY_HOST)" >&2; exit 1; }
[ -n "$DOMAIN" ]      || { echo "--domain is required (or set DEPLOY_DOMAIN)" >&2; exit 1; }
for tool in git jq curl ssh; do
    command -v "$tool" >/dev/null || { echo "$tool is required." >&2; exit 1; }
done

if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then
    echo "This clone is shallow, so the planner cannot tell which commits are ancestors of the target." >&2
    echo "Fetch the full history first (in GitHub Actions: actions/checkout with fetch-depth: 0)." >&2
    exit 1
fi
TARGET=$(git rev-parse --verify --quiet "${TARGET_REF}^{commit}") || {
    echo "Cannot resolve '$TARGET_REF' to a commit. Fetch it first (for example 'git fetch origin main')." >&2
    exit 1
}

SSH="${REMOTE_USER}@${REMOTE_HOST}"

# A run that cannot be listed cannot be planned, and a plan that leaves runs out without saying so
# would look complete. So an ssh failure stops the planner, unlike deployed-versions.sh, which still
# prints the rows it can.
RUNS=$(list_runs "$SSH") || { echo "Could not list the runs on $REMOTE_HOST over ssh." >&2; exit 1; }

# One line per part, tab-separated: component, kind, part, app, running commit, action, reason.
PARTS=""
add_part() {
    PARTS+="$(printf '%s\t' "$@")"$'\n'
}

# Decide a part from a stamp object (JSON with .commit and .dirty) or from the reason it has none.
#   plan_part <component> <kind> <part> <app> <stamp-json-or-empty> [<skip-reason>]
plan_part() {
    local component="$1" kind="$2" part="$3" app="$4" stamp="$5" skip="${6:-}"
    local running="" dirty=false decision
    if [ -n "$skip" ]; then
        add_part "$component" "$kind" "$part" "$app" "" skip "$skip"
        return
    fi
    if [ -n "$stamp" ]; then
        running=$(jq -r '.commit // ""' <<< "$stamp" 2>/dev/null || echo "")
        # Only an explicit true counts. null means the stamp could not tell, which only happens in
        # local dev, where the backend reads git instead of a stamp.
        [ "$(jq -r '.dirty // false' <<< "$stamp" 2>/dev/null || echo false)" = true ] && dirty=true
    fi
    # A backend's inputs depend on its kind (which scripts directory ships with it), a frontend's on
    # its app.
    if [ "$part" = backend ]; then
        decision=$(decide_part "$running" "$dirty" "$TARGET" backend "$kind")
    else
        decision=$(decide_part "$running" "$dirty" "$TARGET" frontend "$app")
    fi
    add_part "$component" "$kind" "$part" "$app" "$running" "${decision% *}" "${decision#* }"
}

fetch() {
    curl -fsS --max-time 8 "$1" 2>/dev/null || true
}

# The stamp of one part of a /healthz body, or nothing. "null" (no stamp) prints nothing.
#   healthz_stamp <body> <backend|frontend>
healthz_stamp() {
    jq -c --arg part "$2" '.version[$part] // empty' <<< "$1" 2>/dev/null || true
}

# The lobby and the runs answer /healthz with both stamps. Plan both parts of one of them.
#   plan_component <component> <kind> <url> <fixed-app-or-empty>
plan_component() {
    local component="$1" kind="$2" url="$3" app="$4" body frontend
    body=$(fetch "$url/healthz")
    if [ -z "$body" ] || ! jq -e . >/dev/null 2>&1 <<< "$body"; then
        plan_part "$component" "$kind" backend "" "" unreachable
        plan_part "$component" "$kind" frontend "$app" "" unreachable
        return
    fi
    frontend=$(healthz_stamp "$body" frontend)
    if [ -z "$app" ]; then
        # A run's app depends on its Run mode, which its bundle's stamp names. A bundle too old to
        # name it could be either, and part_paths covers both.
        app=$(jq -r '.app // ""' <<< "${frontend:-null}" 2>/dev/null || echo "")
        case "$app" in freeplay | workshop) ;; *) app="" ;; esac
    fi
    plan_part "$component" "$kind" backend "" "$(healthz_stamp "$body" backend)"
    plan_part "$component" "$kind" frontend "$app" "$frontend"
}

plan_component lobby lobby "https://lobby.$DOMAIN" lobby

while read -r slug state; do
    [ -n "$slug" ] || continue
    if [ "$state" = ended ]; then
        # Not probed: an ended run serves nothing, and deploy-instance.sh would refuse it anyway.
        plan_part "$slug" run backend "" "" ended
        plan_part "$slug" run frontend "" "" ended
    else
        plan_component "$slug" run "https://$slug.$DOMAIN" ""
    fi
done <<< "$(sort <<< "$RUNS")"

# The landing is static, so it has only a frontend part. Its stamp is build-info.json at the apex.
# The apex answers a missing file with index.html, which is not JSON and so reads as no stamp.
LANDING=$(fetch "https://$DOMAIN/build-info.json")
if [ -z "$LANDING" ]; then
    plan_part landing landing frontend landing "" unreachable
else
    plan_part landing landing frontend landing "$(jq -c . <<< "$LANDING" 2>/dev/null || true)"
fi

# Assemble the plan. A component's command comes from its two parts: no flag when both deploy,
# otherwise the flag for the one that does. The landing has no backend part, and deploy-landing.sh
# takes no part flag.
PLAN=$(printf '%s' "$PARTS" | jq -R -s \
    --arg ref "$TARGET_REF" --arg commit "$TARGET" '
    [ split("\n")[] | select(length > 0) | split("\t")
      | { component: .[0], kind: .[1], part: .[2], app: (if .[3] == "" then null else .[3] end),
          running: (if .[4] == "" then null else .[4] end), action: .[5], reason: .[6] } ] as $parts
    | { target: { ref: $ref, commit: $commit },
        parts: $parts,
        deploys: [
          $parts | group_by(.component) | map(sort_by(.part))
          | sort_by({lobby: 0, run: 1, landing: 2}[.[0].kind], .[0].component)[]
          | (map(select(.part == "backend" and .action == "deploy")) | length > 0) as $be
          | (map(select(.part == "frontend" and .action == "deploy")) | length > 0) as $fe
          | select($be or $fe)
          | .[0] as $c
          | { component: $c.component, kind: $c.kind,
              command: (
                { lobby: ["scripts/deploy-lobby.sh"],
                  run: ["scripts/deploy-instance.sh", "--instance", $c.component],
                  landing: ["scripts/deploy-landing.sh"] }[$c.kind]
                + (if $c.kind == "landing" or ($be and $fe) then []
                   elif $be then ["--backend-only"] else ["--frontend-only"] end)) } ]
      }')

if [ "$JSON" = true ]; then
    echo "$PLAN"
    exit 0
fi

echo "Target: $TARGET_REF = ${TARGET:0:9}"
echo
{
    echo "COMPONENT|PART|APP|RUNNING|ACTION|REASON"
    jq -r '.parts[] | [.component, .part, (.app // "-"), ((.running // "-")[0:9]), .action, .reason] | join("|")' <<< "$PLAN"
} | column -t -s '|'
echo
if [ "$(jq '.deploys | length' <<< "$PLAN")" -eq 0 ]; then
    echo "Nothing to deploy."
else
    echo "Deploys, in order (add --server, --domain and --yes):"
    echo "  (the deploy scripts build what is checked out: run them from a clean checkout of ${TARGET:0:9})"
    jq -r '.deploys[] | "  " + (.command | join(" "))' <<< "$PLAN"
fi
echo
echo "Reasons: changed = the part's build inputs changed | unchanged = they did not"
echo "  not-forward = the running commit is not an ancestor of the target (a branch deploy or a pin)"
echo "  dirty = built from uncommitted changes | no-stamp = no commit to compare"
echo "  unreachable = no answer | ended = the reaper stopped and disabled the run"
