# shellcheck shell=bash
# Energetica — find the game runs on a server, and tell a live run from a reaped one.
#
# Sourced by list-instances.sh, deployed-versions.sh and deploy-instance.sh, and meant for the
# deploy planner too, so that every script lists the same runs and gives the same answer about
# each one.
#
# A run is its systemd unit, energetica-<slug>.service. The server-wide units that share the prefix
# (the lobby, the lobby service and the reaper) are not runs and are dropped by name.
# backend/tests/unit/scripts/test_reserved_unit_names.py keeps that list in step with the units in
# scripts/infra.
#
# A run is **ended** once the reaper has stopped and disabled its unit: the unit is inactive AND
# not enabled. That is the same test scripts/infra/reap-instances.sh uses to skip a run it has
# already reaped. The unit file, vhost, certificate and save stay in place, so the unit is still
# listed, but nothing should probe, deploy to or restart it. A run stopped and disabled by hand
# reads as ended too, which is right: it is down on purpose. A run that is stopped but still
# enabled is NOT ended. It should be up, so the scripts report it as down.
#
# Both checks are read-only systemctl queries, so the deploy user runs them without sudo.

# Shell run on the server. It defines two functions:
#   run_slugs          — one slug per line, for every run unit on the server. Fails if systemctl
#                        cannot list the units, and succeeds with no output when there are no runs.
#   run_state <slug>   — prints "live", "ended" or "missing" (no such unit)
# Callers send it over ssh followed by their own commands.
RUN_UNITS_REMOTE='
run_slugs() {
    run_units_=$(systemctl list-unit-files --no-legend "energetica-*.service" 2>/dev/null) || return 1
    printf "%s\n" "$run_units_" \
        | awk "{print \$1}" \
        | sed -nE "s/^energetica-(.+)\.service$/\1/p" \
        | grep -vxE "lobby|lobby-service|reaper" || true
}
run_state() {
    if [ -z "$(systemctl list-unit-files --no-legend "energetica-$1.service" 2>/dev/null)" ]; then
        echo missing
    elif ! systemctl is-active --quiet "energetica-$1" && ! systemctl is-enabled --quiet "energetica-$1" 2>/dev/null; then
        echo ended
    else
        echo live
    fi
}
'

# Print "<slug> <state>" for every run on the server, one per line. Fails if ssh fails or systemctl
# cannot list the units, so a server whose runs cannot be read is not mistaken for one with no runs.
#   list_runs <user@host>
list_runs() {
    # shellcheck disable=SC2016  # $slug and $slugs expand on the server
    ssh "$1" "$RUN_UNITS_REMOTE"'
slugs=$(run_slugs) || exit 1
for slug in $slugs; do echo "$slug $(run_state "$slug")"; done'
}

# Print the state of one run: "live", "ended" or "missing". Prints nothing if ssh fails, so a
# caller must treat anything else as an error rather than as "live".
#   run_state_on <user@host> <slug>
run_state_on() {
    ssh "$1" "$RUN_UNITS_REMOTE"'
run_state '"'$2'" 2>/dev/null || true
}
