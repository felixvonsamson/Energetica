#!/bin/bash
# Shared by the deploy scripts: let run-deploys.sh tell a failed deploy that changed the server
# from one that did not.
#
#   source scripts/lib/deploy-outcome.sh
#   ...                                    # checks and the build: a failure here changes nothing
#   mark_server_changing                   # just before the first write to the server
#
# When DEPLOY_SERVER_CHANGED_FILE is set, mark_server_changing creates that file. run-deploys.sh
# sets it for each deploy, and restores the previous commit only when a deploy failed and left the
# file behind (see "Deploying on merge" in docs/backend/deployment.md). A deploy that fails before
# its first write leaves the server as it was, so there is nothing to restore. Run by hand, with
# the variable unset, it does nothing.
#
# This is a file rather than an exit code set from an EXIT trap because the bash that ships with
# macOS (3.2) runs such a trap with $? = 0 after an unset variable under `set -eu`, so the trap
# would turn that failure into a success.

mark_server_changing() {
    [ -z "${DEPLOY_SERVER_CHANGED_FILE:-}" ] || : > "$DEPLOY_SERVER_CHANGED_FILE"
}
