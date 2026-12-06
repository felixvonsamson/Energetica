#!/bin/bash
set -euo pipefail

# shellcheck source=lib/deploy-outcome.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/deploy-outcome.sh"
# shellcheck source=lib/version-stamp.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/version-stamp.sh"
# shellcheck source=lib/backend-wheel.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/backend-wheel.sh"
# shellcheck source=lib/backend-sync.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/backend-sync.sh"
# shellcheck source=lib/bundle-stamp.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/bundle-stamp.sh"

# Energetica — deploy the lobby service (backend + SPA bundle, rsync only, no git).
#
#   ./scripts/deploy-lobby.sh --server <ssh-host> --domain <apex> \
#        [--yes] [--skip-build] [--frontend-only | --backend-only]
#
# --frontend-only ships only the lobby bundle: no wheel, no install, no restart, and
# DEPLOYED_VERSION.json is left alone, so /healthz keeps reporting the backend that is actually
# running. --backend-only ships everything except the bundle, which stays as it is on the server.
# CD uses them to deploy only the part of the lobby whose build inputs changed.
#
# Builds the lobby bundle and the backend wheel locally, rsyncs the two entry points, the wheel
# and dist-lobby to /var/www/energetica-lobby, installs the project into the server venv,
# restarts both lobby processes, and health-checks them. The install is not optional:
# the backend lives under backend/src/ and is imported as an installed package, so a deploy that
# skips it leaves the services unable to start.
#
# The lobby is two processes from the one checkout (ADR-0009): the lobby service
# (energetica-lobby-service, which owns lobby.db and runs its schema migrations when it
# starts) and the lobby backend (energetica-lobby, the public web app). The service restarts
# first. Its socket stays open across the restart, so runs and the lobby backend wait for it
# rather than fail.
#
# The first run after setup-lobby.sh is what actually STARTS the lobby backend.

REMOTE_HOST="${DEPLOY_HOST:-}"
# Never varied across this server's history — hardcoded rather than a configurable
# parameter (YAGNI); the OS account named "deploy" must already exist.
readonly REMOTE_USER="deploy"
DOMAIN="${DEPLOY_DOMAIN:-}"
AUTO_CONFIRM=false
SKIP_BUILD=false
FRONTEND_ONLY=false
BACKEND_ONLY=false
REMOTE_PATH=/var/www/energetica-lobby

while [[ $# -gt 0 ]]; do
    case "$1" in
        --server) REMOTE_HOST="$2"; shift 2 ;;
        --domain) DOMAIN="$2"; shift 2 ;;
        --yes) AUTO_CONFIRM=true; shift ;;
        --skip-build) SKIP_BUILD=true; shift ;;
        --frontend-only) FRONTEND_ONLY=true; shift ;;
        --backend-only) BACKEND_ONLY=true; shift ;;
        *) echo "Unknown option: $1"; exit 1 ;;
    esac
done
if [ "$FRONTEND_ONLY" = true ] && [ "$BACKEND_ONLY" = true ]; then
    echo "--frontend-only and --backend-only cannot be combined. Pass neither to deploy both parts."
    exit 1
fi
# Which parts this deploy ships.
SHIP_BACKEND=true; SHIP_FRONTEND=true
[ "$FRONTEND_ONLY" = true ] && SHIP_BACKEND=false
[ "$BACKEND_ONLY" = true ] && SHIP_FRONTEND=false

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_step()    { echo -e "${YELLOW}→ $1${NC}"; }
log_success() { echo -e "${GREEN}✓ $1${NC}"; }
log_error()   { echo -e "${RED}✗ $1${NC}"; }
log_info()    { echo -e "${BLUE}ℹ $1${NC}"; }

[ -n "$REMOTE_HOST" ] || { log_error "--server is required (or set DEPLOY_HOST)"; exit 1; }
[ -n "$DOMAIN" ]      || { log_error "--domain is required (or set DEPLOY_DOMAIN)"; exit 1; }

# jq is used locally to compare the served bundle's stamp with the one just built
# (scripts/lib/bundle-stamp.sh). Without it that check would fail only after the deploy had
# shipped, and blame the stamp. So fail here, before anything changes on the server.
command -v jq >/dev/null || { log_error "jq is required on this machine (used to check the served bundle). Install it (e.g. 'brew install jq')."; exit 1; }

FQDN="lobby.$DOMAIN"
SSH="${REMOTE_USER}@${REMOTE_HOST}"

# No StrictHostKeyChecking override: SSH's default surfaces an unexpected/first-seen host key
# instead of silently trusting it (CI pre-populates known_hosts).
if ! ssh -o ConnectTimeout=5 "$SSH" exit 2>/dev/null; then
    log_error "Cannot SSH to $SSH"
    exit 1
fi

# Every check in this section guards the backend, so a --frontend-only deploy skips them.
if [ "$SHIP_BACKEND" = true ]; then
    # --- 1. Deploy precondition: the lobby service units are installed ----------------
    # setup-base.sh installs them. A box provisioned before the lobby service existed needs a re-run.
    log_step "Checking that the lobby service socket is installed..."
    if ! ssh "$SSH" "systemctl is-enabled --quiet energetica-lobby-service.socket"; then
        log_error "energetica-lobby-service.socket is not enabled on the server."
        echo "Re-run setup-base.sh on the server (it is idempotent), then deploy again."
        exit 1
    fi
    log_success "Lobby service socket installed"

    # The lobby service runs as its own user and keeps lobby.db and the signing secret in a private
    # dir (#1284). setup-base.sh creates both and moves accounts.db there; a box set up before needs a
    # re-run. Deploying first would leave the database readable by every run.
    log_step "Checking that the lobby service runs as its own user..."
    if [ "$(ssh "$SSH" "systemctl show --property=User --value energetica-lobby-service")" != "energetica-lobby-service" ]; then
        log_error "energetica-lobby-service does not run as the energetica-lobby-service user."
        echo "Re-run setup-base.sh on the server (it is idempotent; see docs/backend/deployment.md), then deploy again."
        exit 1
    fi
    log_success "Lobby service runs as its own user"

    # The lobby service imports from the lobby's venv, so the energetica user, which runs every game
    # instance, must not be able to write to it: a file planted in site-packages would run as the
    # service's user. setup-lobby.sh hands the venv to the deploy user; a box set up before needs a
    # re-run.
    log_step "Checking that the deploy user owns the lobby's venv..."
    if [ "$(ssh "$SSH" "stat -c %U $REMOTE_PATH/.venv")" != "$REMOTE_USER" ]; then
        log_error "$REMOTE_PATH/.venv is not owned by $REMOTE_USER."
        echo "Re-run setup-lobby.sh on the server (it is idempotent), then deploy again."
        exit 1
    fi
    log_success "Lobby venv is the deploy user's"

    # setup-lobby.sh renders the lobby backend's unit, and only a unit rendered since the lobby service
    # existed tells the backend where the service's socket is. Without it the new backend looks for a
    # dev socket and answers every login with a 503. Re-running setup-lobby.sh re-renders the unit.
    log_step "Checking that the lobby backend's unit knows the lobby service socket..."
    if ! ssh "$SSH" "systemctl show --property=Environment energetica-lobby | grep -q ENERGETICA_LOBBY_SERVICE_SOCKET="; then
        log_error "energetica-lobby.service does not set ENERGETICA_LOBBY_SERVICE_SOCKET."
        echo "Re-run setup-lobby.sh on the server (it is idempotent) to install the current unit, then deploy again."
        exit 1
    fi
    log_success "Lobby backend unit is current"
fi

# --- 2. Build ---------------------------------------------------------------------
LOBBY_DIST=./frontend/apps/lobby/dist
if [ "$SHIP_FRONTEND" = false ]; then
    log_info "Not building the lobby bundle (--backend-only): the bundle on the server stays as it is"
elif [ "$SKIP_BUILD" = false ]; then
    log_step "Building lobby bundle..."
    # No VITE_APEX_DOMAIN here: the lobby derives the apex from its own hostname at
    # runtime (frontend/apps/lobby/src/lib/lobby.ts), so the bundle is domain-agnostic.
    ( cd frontend && bun run build:lobby )
    log_success "Lobby bundle built"
else
    log_info "Skipping build (--skip-build)"
fi
# Check that there is a bundle before anything is synced, so a missing one (say, --skip-build with
# nothing built) changes nothing on the server. Its stamp is also what the health check compares
# with the served copy.
if [ "$SHIP_FRONTEND" = true ] && [ ! -f "$LOBBY_DIST/build-info.json" ]; then
    log_error "$LOBBY_DIST/build-info.json is missing. Build the bundle (drop --skip-build), then deploy again."
    exit 1
fi
if [ "$SHIP_BACKEND" = true ]; then
    build_backend_wheel   # see scripts/lib/backend-wheel.sh for why this is not behind --skip-build
fi

# --- 3. Confirm --------------------------------------------------------------------
echo
log_step "Deployment summary:"
echo "  Lobby:   https://$FQDN"
echo "  Remote:  $SSH:$REMOTE_PATH"
if [ "$SHIP_BACKEND" = false ]; then
    echo "  Steps:   rsync lobby bundle → check the served bundle (no install, no restart)"
elif [ "$SHIP_FRONTEND" = false ]; then
    echo "  Steps:   rsync backend → install backend → restart lobby service → restart lobby backend → health check"
else
    echo "  Steps:   rsync backend → rsync lobby bundle → install backend → restart lobby service → restart lobby backend → health check"
fi
echo
if [ "$AUTO_CONFIRM" = false ]; then
    read -r -p "Continue? (y/n) " -n 1 -r; echo
    [[ $REPLY =~ ^[Yy]$ ]] || { echo "Cancelled."; exit 0; }
fi

# From here on the deploy writes to the server, so if it fails, CD restores the previous commit
# (see scripts/lib/deploy-outcome.sh).
mark_server_changing

if [ "$SHIP_BACKEND" = true ]; then
    # --- 4. rsync backend code ----------------------------------------------------------
    # Ships the two entry points the lobby units run, backend/main_lobby.py and
    # backend/main_lobby_service.py, to the top of the lobby dir, and the wheel built above, which
    # step 6 installs. Nothing else: see scripts/lib/backend-sync.sh for the allowlist and for what
    # --delete leaves alone.
    sync_backend "$SSH:$REMOTE_PATH" dist-lobby main_lobby.py main_lobby_service.py

    # --- 4b. rsync lobby-scoped scripts (flattened: scripts/lobby/* → scripts/*) --------------
    log_step "Syncing lobby scripts..."
    # -rlptz, not -az: -g would copy the local group onto the server dir (see scripts/lib/backend-sync.sh).
    rsync -rlptz --delete ./scripts/lobby/ "$SSH:$REMOTE_PATH/scripts/" >/dev/null
    log_success "Lobby scripts synced"
fi

if [ "$SHIP_FRONTEND" = true ]; then
    # --- 5. rsync lobby bundle (hashed assets need pruning → --delete) ------------------
    log_step "Syncing lobby bundle..."
    # Apache reads the bundle via the energetica group (the tree is 2750 deploy:energetica), and
    # rsync -p preserves permissions — a restrictive local umask would otherwise ship files
    # www-data cannot read (SPA 403s after an apparently successful deploy). rsync's --chmod would
    # fix perms during transfer, but macOS's openrsync either rejects it or ignores it (see
    # scripts/lib/backend-sync.sh). So normalise the *local* bundle first and let rsync -p carry
    # those perms across in a single pass: dirs 755, files 644 (u=rwX gives dirs +x, files stay
    # non-exec). Doing it locally rather than as a second server-side chmod keeps the transfer
    # atomic — there is no window where Apache serves a just-rsynced file with the wrong perms.
    # World bits are moot — others cannot traverse the root.
    # The lobby app builds to frontend/apps/lobby/dist; the server keeps serving it from dist-lobby/.
    chmod -R u=rwX,g=rX,o=rX "$LOBBY_DIST"
    # -rlptz, not -az: -g would copy the local group onto the server dir (see scripts/lib/backend-sync.sh).
    rsync -rlptz --delete "$LOBBY_DIST/" "$SSH:$REMOTE_PATH/dist-lobby/" >/dev/null
    log_success "Lobby bundle synced"
fi

# Steps 6 to 7b touch only the backend. The running lobby backend reads the bundle's stamp afresh on
# every /healthz, so after a --frontend-only deploy it reports the new bundle without a restart.
if [ "$SHIP_BACKEND" = true ]; then
    # --- 6. Install the backend into the server venv --------------------------------------
    install_backend_wheel "$SSH" "$REMOTE_PATH" --as-deploy-user

    # --- 6b. Stamp the deployed backend version ----------------------------------------
    # The server has no .git (the deploy ships no source tree), so the commit is captured here on the
    # deploy machine and written as DEPLOYED_VERSION.json, read by backend/src/energetica/kernel/version.py. Both lobby
    # processes run from this checkout and report this stamp. Written before the restarts because the
    # lobby backend also reads it, once per process on first use, to name itself in the
    # X-Energetica-Caller header it sends the lobby service. If the stamp were written after the
    # restarts, the lobby backend would name the previous deploy's commit until its next restart
    # (#1356). The cost is that /healthz reports
    # the new commit from here on even if a restart below fails, but then the deploy fails loudly.
    stamp_deployed_version "$SSH" "$REMOTE_PATH"

    # --- 7. Restart the lobby service, then check it over its socket -------------------
    # It runs pending schema migrations before serving, so a failed migration shows up here as a
    # service that does not stay up. The deploy user is in the energetica group, so it may connect.
    log_step "Restarting energetica-lobby-service (runs pending migrations)..."
    if ! ssh "$SSH" "sudo systemctl restart energetica-lobby-service"; then
        log_error "Restart command failed"
        echo "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby-service -n 50'"
        exit 1
    fi
    SERVICE_HEALTH=$(ssh "$SSH" "curl -s --max-time 30 --unix-socket /run/energetica/lobby-service.sock http://lobby-service/internal/v1/healthz" || true)
    if ! echo "$SERVICE_HEALTH" | grep -q '"status":"ok"'; then
        log_error "lobby service is not healthy: ${SERVICE_HEALTH:-no answer}"
        echo "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby-service -n 50'"
        exit 1
    fi
    log_success "Lobby service healthy: $SERVICE_HEALTH"

    # --- 7b. Restart the lobby backend (first deploy: starts) ----------------------------
    log_step "Restarting energetica-lobby..."
    if ! ssh "$SSH" "sudo systemctl restart energetica-lobby"; then
        log_error "Restart command failed"
        echo "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby -n 50'"
        exit 1
    fi
    if ! ssh "$SSH" "systemctl is-active --quiet energetica-lobby"; then
        log_error "Service failed to start"
        echo "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby -n 50'"
        exit 1
    fi
    log_success "Lobby backend is running"
fi

# --- 8. Health check ------------------------------------------------------------------
# /healthz exists (and is now proxied — see apache-lobby.conf) but only reports the
# already-stamped commit, not whether the just-deployed code is actually serving
# correctly, so four probes cover that chain instead:
#   - SPA shell 200 → Apache serves the bundle;
#   - unauthenticated my-runs 401 → vhost → proxy → uvicorn wiring is up;
#   - login with a nonexistent user → 401 USER_NOT_FOUND proves the lobby backend reaches
#     the lobby service and the service reads lobby.db (my-runs alone rejects at the
#     cookie check, before calling the service, so it cannot prove that — a broken path
#     answers 503 or 500 here). The probe username is 22 chars, above signup's 18-char
#     cap, so it can never be a real account.
#   - instances.json 200 → the manifest Alias off the landing dir serves the picker's
#     "open runs". Every instance deployment publishes the manifest, so on a box with a
#     run a 404/403 means the Alias or the file's permissions are broken.
# A --frontend-only deploy restarted nothing, so only the SPA shell probe is about it, and a
# backend problem it did not cause must not fail it. It runs that probe alone.
log_step "Waiting for https://$FQDN to answer..."
HEALTH_DEADLINE=$(( $(date +%s) + 120 ))
HEALTH_OK=false
while [ "$(date +%s)" -lt "$HEALTH_DEADLINE" ]; do
    if [ "$SHIP_BACKEND" = false ]; then
        SPA_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$FQDN/" || true)
        if [ "$SPA_CODE" = "200" ]; then HEALTH_OK=true; break; fi
        sleep 5
        continue
    fi
    SPA_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$FQDN/" || true)
    API_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$FQDN/api/v1/lobby/my-runs" || true)
    MANIFEST_CODE=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$FQDN/instances.json" || true)
    LOGIN_BODY=$(curl -s --max-time 5 -H 'Content-Type: application/json' \
        -d '{"username":"__deploy_healthcheck__","password":"deploy-probe"}' \
        "https://$FQDN/api/v1/auth:login" || true)
    if [ "$SPA_CODE" = "200" ] && [ "$API_CODE" = "401" ] && [ "$MANIFEST_CODE" = "200" ] \
        && echo "$LOGIN_BODY" | grep -q "USER_NOT_FOUND"; then
        HEALTH_OK=true; break
    fi
    sleep 5
done
if [ "$HEALTH_OK" != true ] && [ "$SHIP_BACKEND" = false ]; then
    log_error "The lobby SPA did not load within 120s (spa=$SPA_CODE)"
    echo "Check that Apache can read the bundle: ssh $SSH 'ls -l $REMOTE_PATH/dist-lobby/index.html'"
    exit 1
fi
if [ "$HEALTH_OK" != true ]; then
    log_error "lobby did not become healthy within 120s (spa=$SPA_CODE my-runs=$API_CODE manifest=$MANIFEST_CODE login=$LOGIN_BODY)"
    [ "$MANIFEST_CODE" = "200" ] || echo "instances.json is published by each instance backend on startup — if missing, restart an instance; if it 403s, check its permissions in /var/www/energetica-landing/."
    echo "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby -f' (and -u energetica-lobby-service)"
    exit 1
fi
# The bundle Apache serves must be the one this deploy built. A --frontend-only deploy has no other
# evidence that it changed anything. A --backend-only deploy built no bundle, so it has nothing to
# compare.
if [ "$SHIP_FRONTEND" = true ]; then
    if ! served_stamp_matches "$LOBBY_DIST/build-info.json" "https://$FQDN/build-info.json"; then
        log_error "Apache does not serve the bundle this deploy built: $STAMP_DETAIL."
        echo "Compare what was synced with what Apache serves:"
        echo "  ssh $SSH 'cat $REMOTE_PATH/dist-lobby/build-info.json'"
        echo "  ssh $SSH 'grep DocumentRoot /etc/apache2/sites-available/energetica-lobby.conf'"
        exit 1
    fi
fi
if [ "$SHIP_BACKEND" = true ]; then
    log_success "Lobby healthy (SPA 200, my-runs 401, manifest 200, lobby service reachable)"
else
    log_success "Lobby SPA loads, and Apache serves the bundle this deploy built"
fi

echo
log_success "Deployed lobby → https://$FQDN"
log_info "Logs: ssh $SSH 'sudo journalctl -u energetica-lobby -f'"
