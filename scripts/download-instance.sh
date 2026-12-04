#!/bin/bash
set -euo pipefail

# Energetica — download an instance's game state (the `instance/` dir) for backup.
#
#   ./scripts/download-instance.sh --server <ssh-host> --instance <instance> \
#        [--dest <local-dir>]
#
# Tars the instance's engine state on the server, scps it down, and cleans up the
# remote tarball. Game state lives at /var/www/energetica-{instance}/instance/.

REMOTE_HOST="${DEPLOY_HOST:-}"
# Never varied across this server's history — hardcoded rather than a configurable
# parameter (YAGNI); the OS account named "deploy" must already exist.
readonly REMOTE_USER="deploy"
INSTANCE=""
LOCAL_DEST="$HOME/Downloads"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --server) REMOTE_HOST="$2"; shift 2 ;;
        --instance) INSTANCE="$2"; shift 2 ;;
        --dest) LOCAL_DEST="$2"; shift 2 ;;
        *) echo "Unknown option: $1"; exit 1 ;;
    esac
done

[ -n "$REMOTE_HOST" ] || { echo "✗ --server is required (or set DEPLOY_HOST)"; exit 1; }
[ -n "$INSTANCE" ]    || { echo "✗ --instance is required"; exit 1; }

# Validate the slug — it is interpolated into the remote path and a tar command. The reserved
# names are the ones setup-instance.sh refuses to create.
if ! [[ "$INSTANCE" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || [[ "$INSTANCE" =~ ^(landing|lobby|lobby-service|reaper)$ ]]; then
    echo "✗ Invalid instance slug: '$INSTANCE' (lowercase kebab-case, not landing, lobby, lobby-service or reaper)"
    exit 1
fi

REMOTE_PATH="/var/www/energetica-$INSTANCE"
SSH="${REMOTE_USER}@${REMOTE_HOST}"
FILENAME="energetica-$INSTANCE-$(date +%Y%m%d-%H%M%S).tar.gz"
REMOTE_TMP="/tmp/$FILENAME"

echo "→ Compressing $INSTANCE state on $SSH..."
# A Workshop Run's credentials file (#1385) is readable by the Run alone, so tar could not read it, and it holds
# plain passwords that must not end up in a backup.
ssh "$SSH" "tar -czf ${REMOTE_TMP} --exclude=instance/workshop_credentials.json -C ${REMOTE_PATH} instance/"

echo "→ Downloading to ${LOCAL_DEST}/${FILENAME}..."
scp "${SSH}:${REMOTE_TMP}" "${LOCAL_DEST}/${FILENAME}"

echo "→ Cleaning up remote..."
ssh "$SSH" "rm ${REMOTE_TMP}"

echo "✓ Saved to ${LOCAL_DEST}/${FILENAME}"
