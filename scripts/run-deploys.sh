#!/bin/bash
set -euo pipefail

# Energetica — run the deploys in a plan from plan-deploys.sh, in order, and report each result.
#
#   ./scripts/run-deploys.sh --plan <plan.json> --server <ssh-host> --domain <apex> \
#        [--dry-run] [--summary <file>]
#
# This is the step that CD runs on every merge to main, after the planner (see "Deploying on
# merge" in docs/backend/deployment.md). It runs each command in the plan's "deploys" list, in the
# plan's order, adding --server, --domain and --yes:
#
#   - If the lobby's deploy fails, nothing after it runs. Runs talk to the lobby, so they are left
#     on the code they have rather than moved forward against a lobby in an unknown state.
#   - If a run's deploy fails, the other runs and the landing still deploy.
#
# It exits 1 if any deploy failed, so the job fails and GitHub notifies whoever merged. The plan's
# parts and each deploy's result are printed, and also written as Markdown to --summary (in
# GitHub Actions, $GITHUB_STEP_SUMMARY) when given.
#
# --dry-run prints the plan and runs nothing.
#
# The deploy scripts build whatever is checked out and stamp it as the deployed commit, so this
# refuses to start unless HEAD is the plan's target and the tree is clean. It also checks the tree
# before each deploy: a build that left files behind would make every later deploy stamp itself
# dirty, and the planner skips dirty parts from then on. Requires jq and git.

REMOTE_HOST="${DEPLOY_HOST:-}"
DOMAIN="${DEPLOY_DOMAIN:-}"
PLAN_FILE=""
DRY_RUN=false
SUMMARY=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --plan) PLAN_FILE="$2"; shift 2 ;;
        --server) REMOTE_HOST="$2"; shift 2 ;;
        --domain) DOMAIN="$2"; shift 2 ;;
        --dry-run) DRY_RUN=true; shift ;;
        --summary) SUMMARY="$2"; shift 2 ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

[ -n "$PLAN_FILE" ]   || { echo "--plan is required" >&2; exit 1; }
[ -f "$PLAN_FILE" ]   || { echo "No plan file at $PLAN_FILE" >&2; exit 1; }
[ -n "$REMOTE_HOST" ] || { echo "--server is required (or set DEPLOY_HOST)" >&2; exit 1; }
[ -n "$DOMAIN" ]      || { echo "--domain is required (or set DEPLOY_DOMAIN)" >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is required." >&2; exit 1; }

PLAN=$(jq -c . "$PLAN_FILE") || { echo "$PLAN_FILE is not valid JSON." >&2; exit 1; }
TARGET=$(jq -r '.target.commit // ""' <<< "$PLAN")
[ -n "$TARGET" ] || { echo "The plan names no target commit." >&2; exit 1; }

# The commands in the plan are relative to the repo root.
cd "$(git rev-parse --show-toplevel)"

# Write a line to the summary file, if there is one.
summary() {
    [ -z "$SUMMARY" ] || printf '%s\n' "$*" >> "$SUMMARY"
}

# --- the plan --------------------------------------------------------------------------------------

summary "## Deploy plan for \`${TARGET:0:9}\`"
summary ""
summary "| Component | Part | App | Running | Action | Reason |"
summary "| --- | --- | --- | --- | --- | --- |"
while IFS= read -r row; do
    summary "$row"
done < <(jq -r '.parts[]
    | "| \(.component) | \(.part) | \(.app // "-") | \((.running // "-")[0:9]) | \(.action) | \(.reason) |"' \
    <<< "$PLAN")
summary ""

echo "Plan for ${TARGET:0:9}:"
jq -r '.parts[] | "  \(.component) \(.part): \(.action) \(.reason)"' <<< "$PLAN"
echo

# Read the deploys into arrays before running any. A deploy script reads stdin (ssh does), so it
# must not run inside a loop that reads the list from stdin.
COMPONENTS=(); KINDS=(); COMMANDS=()
while IFS=$'\t' read -r component kind command; do
    COMPONENTS+=("$component"); KINDS+=("$kind"); COMMANDS+=("$command")
done < <(jq -r '.deploys[] | [.component, .kind, (.command | @json)] | @tsv' <<< "$PLAN")

if [ "${#COMMANDS[@]}" -eq 0 ]; then
    echo "Nothing to deploy."
    summary "Nothing to deploy."
    exit 0
fi

# The command as one line, for logs.
command_line() {
    jq -r 'join(" ")' <<< "$1"
}

if [ "$DRY_RUN" = true ]; then
    echo "Dry run. These would run, in order (with --server, --domain and --yes):"
    summary "Dry run. These would run, in order (with \`--server\`, \`--domain\` and \`--yes\`):"
    summary ""
    for command in "${COMMANDS[@]}"; do
        echo "  $(command_line "$command")"
        summary "- \`$(command_line "$command")\`"
    done
    exit 0
fi

# --- the deploys -----------------------------------------------------------------------------------

if [ "$(git rev-parse HEAD)" != "$TARGET" ]; then
    echo "HEAD is $(git rev-parse --short=9 HEAD), not the plan's target ${TARGET:0:9}." >&2
    echo "The deploy scripts build what is checked out, so check out the target first." >&2
    exit 1
fi

RESULTS=()
FAILED=false
LOBBY_FAILED=false
for i in "${!COMMANDS[@]}"; do
    component="${COMPONENTS[$i]}" kind="${KINDS[$i]}" command="${COMMANDS[$i]}"
    line=$(command_line "$command")
    if [ "$LOBBY_FAILED" = true ]; then
        RESULTS+=("$component|$line|not run: the lobby's deploy failed")
        continue
    fi
    if [ -n "$(git status --porcelain)" ]; then
        echo "The checkout has uncommitted changes, so a deploy would stamp itself dirty:" >&2
        git status --porcelain >&2
        RESULTS+=("$component|$line|failed: the checkout has uncommitted changes")
        FAILED=true
        [ "$kind" = lobby ] && LOBBY_FAILED=true
        continue
    fi

    args=()
    while IFS= read -r arg; do args+=("$arg"); done < <(jq -r '.[]' <<< "$command")

    [ -z "${GITHUB_ACTIONS:-}" ] || echo "::group::$line"
    echo "→ $line"
    status=0
    "${args[@]}" --server "$REMOTE_HOST" --domain "$DOMAIN" --yes < /dev/null || status=$?
    [ -z "${GITHUB_ACTIONS:-}" ] || echo "::endgroup::"

    if [ "$status" -eq 0 ]; then
        echo "✓ $component deployed"
        RESULTS+=("$component|$line|deployed")
    else
        echo "✗ $component failed (exit $status)" >&2
        [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error::Deploying $component failed (exit $status)"
        RESULTS+=("$component|$line|failed (exit $status)")
        FAILED=true
        [ "$kind" = lobby ] && LOBBY_FAILED=true
    fi
done

echo
echo "Results:"
summary "## Results"
summary ""
summary "| Component | Command | Result |"
summary "| --- | --- | --- |"
for result in "${RESULTS[@]}"; do
    IFS='|' read -r component line outcome <<< "$result"
    echo "  $component: $outcome"
    summary "| $component | \`$line\` | $outcome |"
done
if [ "$LOBBY_FAILED" = true ]; then
    summary ""
    summary "The lobby's deploy failed, so the runs and the landing were left as they were."
fi

[ "$FAILED" = false ]
