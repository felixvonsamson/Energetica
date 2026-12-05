#!/bin/bash
# Shared by deploy-instance.sh and deploy-lobby.sh: check that Apache serves the bundle this deploy
# built.
#
#   served_stamp_matches <local-build-info.json> <url>
#
# Every frontend build writes build-info.json into its bundle (buildInfoPlugin in
# frontend/vite.shared.ts), with the commit it was built from and the time of the build. This
# compares the copy Apache serves at <url> with the local one. A match proves that players get the
# bundle just synced, and not an older one or one from another path a vhost points at. The build
# time makes the match specific to this build, not just to this commit.
#
# Requires jq and curl. Callers check for jq before they change anything on the server, since
# without it this check would only fail after the deploy, and would blame the stamp. Returns 0 on a match. On a mismatch it returns 1 and sets STAMP_DETAIL to
# the reason, for the caller's error message.

STAMP_DETAIL=""

# Prints "commit <commit_short> (built <built_at>)" for a stamp on stdin, or nothing if it is not a
# stamp.
_describe_stamp() {
    jq -r 'if .commit_short then "commit \(.commit_short) (built \(.built_at // "at an unknown time"))" else empty end' \
        2>/dev/null || true
}

served_stamp_matches() {
    local local_file="$1" url="$2" local_stamp served_stamp
    # -cS prints each stamp on one line with its keys sorted, so the two compare as plain strings.
    local_stamp=$(jq -cS . "$local_file" 2>/dev/null || true)
    if [ -z "$local_stamp" ]; then
        STAMP_DETAIL="$local_file is missing or is not JSON"
        return 1
    fi
    served_stamp=$(curl -fsS --max-time 5 -H 'Cache-Control: no-cache' "$url" 2>/dev/null \
        | jq -cS . 2>/dev/null || true)
    if [ "$served_stamp" != "$local_stamp" ]; then
        local local_desc served_desc
        local_desc=$(printf '%s' "$local_stamp" | _describe_stamp)
        served_desc=$(printf '%s' "$served_stamp" | _describe_stamp)
        STAMP_DETAIL="$url serves ${served_desc:-no build stamp}, but this deploy built ${local_desc:-a bundle with no commit}"
        return 1
    fi
    return 0
}
