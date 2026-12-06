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
# When a deploy fails after it changed the server (it says so through DEPLOY_SERVER_CHANGED_FILE,
# see scripts/lib/deploy-outcome.sh), the parts it shipped are restored to the commits they were
# running, which the plan read from their stamps. Each restore checks out that commit in a
# temporary worktree and runs that commit's own deploy script, for that part only. Only the
# component that failed is restored: the others keep the new code. A lobby that failed and was
# restored still stops the runs after it. A deploy that failed before it changed the server (a
# build failure, or a vhost or unit that needs root) is not restored, since there is nothing to
# undo.
#
# It exits 1 if any deploy failed, restored or not, so the job fails and GitHub notifies whoever
# merged. The plan's parts, each deploy's result and each restore are printed, and also written as
# Markdown to --summary (in GitHub Actions, $GITHUB_STEP_SUMMARY) when given.
#
# --dry-run prints the plan and runs nothing.
#
# The deploy scripts build whatever is checked out and stamp it as the deployed commit, so this
# refuses to start unless HEAD is the plan's target and the tree is clean. It also checks the tree
# before each deploy: a build that left files behind would make every later deploy stamp itself
# dirty, and the planner skips dirty parts from then on. Requires jq and git, and bun to restore a
# frontend part.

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

if [ "$(git rev-parse HEAD)" != "$TARGET" ]; then
    echo "HEAD is $(git rev-parse --short=9 HEAD), not the plan's target ${TARGET:0:9}." >&2
    echo "The deploy scripts build what is checked out, so check out the target first." >&2
    exit 1
fi

# --- restoring a failed deploy ---------------------------------------------------------------------

# Each deploy creates this file if it starts changing the server (see scripts/lib/deploy-outcome.sh).
SERVER_CHANGED_FILE=$(mktemp "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/energetica-server-changed.XXXXXX")

# Each restore checks out the commit it restores under here, one worktree per commit.
RESTORE_ROOT=""
cleanup() {
    local status=$? worktree
    rm -f "$SERVER_CHANGED_FILE"
    if [ -n "$RESTORE_ROOT" ]; then
        for worktree in "$RESTORE_ROOT"/*; do
            [ -d "$worktree" ] || continue
            git worktree remove --force "$worktree" >/dev/null 2>&1 || true
        done
        rm -rf "$RESTORE_ROOT"
        git worktree prune || true
    fi
    exit "$status"
}
trap cleanup EXIT

# Print the path of a worktree of <commit>, creating it the first time. It runs in a command
# substitution, so RESTORE_ROOT must already be set: an assignment here would be lost.
restore_checkout() {
    local commit="$1"
    local worktree="$RESTORE_ROOT/$commit"
    if [ ! -d "$worktree" ]; then
        git worktree add --detach "$worktree" "$commit" >&2 || return 1
    fi
    printf '%s\n' "$worktree"
}

# The restores for <component>, one per line, tab-separated: part, commit, command (JSON). Each part
# the deploy shipped goes back to the commit the plan read from its stamp. Both parts go back in one
# command when they were on the same commit. Otherwise each gets its own command with its part flag,
# the frontend first: a backend deploy checks that the app loads, so it would fail on a bundle the
# failed deploy left broken. The landing has one part and its script takes no part flag.
restore_commands() {
    jq -r --arg component "$1" '
        [.parts[] | select(.component == $component and .action == "deploy")] as $parts
        | (.deploys[] | select(.component == $component) | .command
           | map(select(. != "--backend-only" and . != "--frontend-only"))) as $base
        | if ($parts | map(.running) | unique | length) == 1 then
              [ (if ($parts | length) == 1 then $parts[0].part else "backend and frontend" end),
                $parts[0].running,
                ($base + (if ($parts | length) == 1 and $parts[0].kind != "landing"
                          then ["--" + $parts[0].part + "-only"] else [] end) | @json) ]
          else
              $parts | sort_by(.part != "frontend")[]
              | [.part, .running, ($base + ["--" + .part + "-only"] | @json)]
          end
        | @tsv' <<< "$PLAN"
}

# Run one restore. Sets RESTORE_DETAIL to the reason on failure.
RESTORE_DETAIL=""
restore_part() {
    local commit="$1" command="$2" worktree flag arg
    local args=()
    while IFS= read -r arg; do args+=("$arg"); done < <(jq -r '.[]' <<< "$command")

    if [ -z "$RESTORE_ROOT" ]; then
        RESTORE_ROOT=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/energetica-restore.XXXXXX")
    fi
    if ! worktree=$(restore_checkout "$commit"); then
        RESTORE_DETAIL="could not check out ${commit:0:9}"
        return 1
    fi
    # A commit from before the part flags existed cannot restore one part alone.
    for flag in "${args[@]:1}"; do
        case "$flag" in
            --backend-only|--frontend-only)
                if ! grep -q -- "$flag" "$worktree/${args[0]}"; then
                    RESTORE_DETAIL="${args[0]} at ${commit:0:9} has no $flag"
                    return 1
                fi ;;
        esac
    done
    # A deploy script builds the wheel and checks instance.json with the checkout's .venv, or else
    # with python3 on PATH. A new worktree has no .venv, so lend it this checkout's, which the deploy
    # that failed just used. The check puts the worktree's own backend/src first on PYTHONPATH, so
    # it still tests the old code.
    if [ -d .venv ] && [ ! -e "$worktree/.venv" ]; then
        ln -s "$PWD/.venv" "$worktree/.venv"
    fi
    # The bundle is built with the old commit's own dependencies. A new worktree has no
    # node_modules.
    if [[ " ${args[*]} " != *" --backend-only "* ]] && [ ! -d "$worktree/frontend/node_modules" ]; then
        if ! (cd "$worktree/frontend" && bun install --frozen-lockfile) >&2; then
            RESTORE_DETAIL="bun install failed at ${commit:0:9}"
            return 1
        fi
    fi
    local status=0
    (cd "$worktree" && "${args[@]}" --server "$REMOTE_HOST" --domain "$DOMAIN" --yes < /dev/null) \
        || status=$?
    if [ "$status" -ne 0 ]; then
        RESTORE_DETAIL="the deploy at ${commit:0:9} exited $status"
        return 1
    fi
}

# Restore every part <component> shipped. Adds a line to RESTORES for each, and returns 1 if any
# restore failed.
RESTORES=()
restore_component() {
    local component="$1" part commit command line failed=0
    while IFS=$'\t' read -r part commit command; do
        line=$(command_line "$command")
        [ -z "${GITHUB_ACTIONS:-}" ] || echo "::group::Restore $component $part to ${commit:0:9}"
        echo "↺ restoring $component $part to ${commit:0:9}: $line"
        if restore_part "$commit" "$command"; then
            [ -z "${GITHUB_ACTIONS:-}" ] || echo "::endgroup::"
            echo "✓ $component $part restored to ${commit:0:9}"
            RESTORES+=("$component|$part|${commit:0:9}|restored")
        else
            [ -z "${GITHUB_ACTIONS:-}" ] || echo "::endgroup::"
            echo "✗ restoring $component $part to ${commit:0:9} failed: $RESTORE_DETAIL" >&2
            [ -z "${GITHUB_ACTIONS:-}" ] \
                || echo "::error::Restoring $component $part failed ($RESTORE_DETAIL). $component is down."
            RESTORES+=("$component|$part|${commit:0:9}|**restore failed ($RESTORE_DETAIL): $component is down**")
            failed=1
        fi
    done < <(restore_commands "$component")
    return "$failed"
}

# --- the deploys -----------------------------------------------------------------------------------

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
    rm -f "$SERVER_CHANGED_FILE"
    DEPLOY_SERVER_CHANGED_FILE="$SERVER_CHANGED_FILE" \
        "${args[@]}" --server "$REMOTE_HOST" --domain "$DOMAIN" --yes < /dev/null || status=$?
    [ -z "${GITHUB_ACTIONS:-}" ] || echo "::endgroup::"

    if [ "$status" -eq 0 ]; then
        echo "✓ $component deployed"
        RESULTS+=("$component|$line|deployed")
    else
        echo "✗ $component failed (exit $status)" >&2
        [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error::Deploying $component failed (exit $status)"
        FAILED=true
        [ "$kind" = lobby ] && LOBBY_FAILED=true
        if [ ! -e "$SERVER_CHANGED_FILE" ]; then
            RESULTS+=("$component|$line|failed (exit $status) before changing the server")
        elif restore_component "$component"; then
            RESULTS+=("$component|$line|failed (exit $status), restored")
        else
            RESULTS+=("$component|$line|failed (exit $status), **restore failed: $component is down**")
        fi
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
if [ "${#RESTORES[@]}" -gt 0 ]; then
    echo
    echo "Restores:"
    summary ""
    summary "## Restores"
    summary ""
    summary "These deploys failed after they changed the server, so each part they shipped was put back on the commit it was running before."
    summary ""
    summary "| Component | Part | Restored to | Result |"
    summary "| --- | --- | --- | --- |"
    for restore in "${RESTORES[@]}"; do
        IFS='|' read -r component part commit outcome <<< "$restore"
        echo "  $component $part → $commit: $outcome"
        summary "| $component | $part | \`$commit\` | $outcome |"
    done
fi
if [ "$LOBBY_FAILED" = true ]; then
    summary ""
    summary "The lobby's deploy failed, so the runs and the landing were left as they were."
fi

[ "$FAILED" = false ]
