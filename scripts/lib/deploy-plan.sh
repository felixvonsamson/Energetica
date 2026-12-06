# shellcheck shell=bash
# Energetica — decide whether one part of a component should be deployed at a target commit.
#
# Sourced by plan-deploys.sh. The tests in backend/tests/unit/scripts/test_deploy_plan.py source it
# too, and run it against a small git history they build.
#
# A component (the lobby, a run, the landing) has a backend part and a frontend part, which the
# deploy scripts ship separately (--backend-only, --frontend-only). The landing has only a frontend.
# Each part is stamped with the commit it was built from, and the planner compares that commit with
# the target to choose one of these outcomes, in this order of precedence:
#
#   skip ended        the reaper stopped and disabled the run (scripts/lib/run-units.sh)
#   skip unreachable  the stamp could not be fetched
#   skip no-stamp     the part answered, but names no commit
#   skip dirty        the part was built from a tree with uncommitted changes, so its commit is not
#                     the whole truth. That is a hand deploy, which CD leaves alone.
#   skip not-forward  the running commit is not an ancestor of the target: deployed by hand from a
#                     branch, or pinned. Deploying the target would move it backwards, possibly onto
#                     state that a hand deploy has already migrated.
#   skip unchanged    nothing in the part's build inputs changed between the two commits
#   deploy changed    otherwise
#
# The first three are read by plan-deploys.sh. decide_part handles the last four.

# The build inputs of each part: the paths whose content ends up in what the part ships. They err
# toward deploying. A path listed here that does not affect the build only costs a redundant deploy,
# while a path missing from here leaves a change undeployed.
#
# Backend: the whole backend project, which is one wheel for the lobby and for every run, except its
# tests, which the wheel does not contain. There is no Python lockfile. Dependencies are pinned in
# backend/pyproject.toml, which is covered. A backend deploy also copies one directory of server-side
# scripts next to the wheel: scripts/lobby/ for the lobby, scripts/instance/ for a run.
BACKEND_PATHS=(backend ':(exclude)backend/tests')
LOBBY_SCRIPTS_PATH=scripts/lobby
RUN_SCRIPTS_PATH=scripts/instance

# Frontend: an app is built from its own directory, the shared packages, and the workspace-wide
# files at the top of frontend/ (bun.lock, package.json, vite.shared.ts, tsconfig, public/, .env
# files). Rather than list those, everything under frontend/ counts except the other apps, so a new
# shared file is covered without editing this list.
FRONTEND_APPS=(freeplay workshop lobby landing)

# Print the pathspecs for a part, one per line.
#   part_paths backend <kind>     <kind> is "lobby" or "run": which scripts directory ships with it
#   part_paths frontend <app>     <app> is one of FRONTEND_APPS, or empty when the stamp names no app
# With no app (a bundle built before the stamp named its app), a run's bundle could be either run
# app, so both count, and only the lobby and landing apps are left out. With no kind, both scripts
# directories count.
part_paths() {
    local part="$1" app="${2:-}" other
    case "$part" in
        backend)
            printf '%s\n' "${BACKEND_PATHS[@]}"
            case "$app" in
                lobby) echo "$LOBBY_SCRIPTS_PATH" ;;
                run) echo "$RUN_SCRIPTS_PATH" ;;
                *) echo "$LOBBY_SCRIPTS_PATH"; echo "$RUN_SCRIPTS_PATH" ;;
            esac
            ;;
        frontend)
            echo frontend
            for other in "${FRONTEND_APPS[@]}"; do
                if [ -n "$app" ]; then
                    [ "$other" = "$app" ] && continue
                else
                    case "$other" in freeplay | workshop) continue ;; esac
                fi
                echo ":(exclude)frontend/apps/$other"
            done
            ;;
        *)
            echo "part_paths: unknown part '$part'" >&2
            return 1
            ;;
    esac
}

# Decide one part, given the commit it runs (as stamped), whether the stamp is dirty, the full
# target commit, and the part and its kind or app as for part_paths. Prints "<action> <reason>", for example
# "skip not-forward" or "deploy changed". Runs git in the current directory, which must be a full
# (not shallow) clone that contains the target.
#   decide_part <running-commit> <dirty: true|false> <target-commit> <part> [app]
decide_part() {
    local running="$1" dirty="$2" target="$3" part="$4" app="${5:-}"
    local -a paths=()
    local path
    if [ -z "$running" ]; then
        echo "skip no-stamp"; return
    fi
    if [ "$dirty" = true ]; then
        echo "skip dirty"; return
    fi
    # A commit missing from a full clone of the target's history cannot be one of its ancestors:
    # it was built from a branch that was never fetched here, or one since rewritten.
    if ! git cat-file -e "${running}^{commit}" 2>/dev/null \
        || ! git merge-base --is-ancestor "$running" "$target" 2>/dev/null; then
        echo "skip not-forward"; return
    fi
    # A read loop rather than mapfile, which the bash 3.2 that macOS ships does not have.
    while IFS= read -r path; do paths+=("$path"); done < <(part_paths "$part" "$app")
    if git diff --quiet "$running" "$target" -- "${paths[@]}"; then
        echo "skip unchanged"
    else
        echo "deploy changed"
    fi
}
