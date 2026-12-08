#!/usr/bin/env bash
# Shared helper: send a phone alert through Buoy's ntfy channel.
# Best-effort: never fails the calling job, never prints the secret.
#
# Usage (after sourcing):  send_alert "Title" "Message" [priority 1-5]

send_alert() {
  local title="$1" message="$2" priority="${3:-4}"
  local base="${ANCHOR_BASE:-https://buoy.thinhalo.com}"
  local secret_file="${ANCHOR_SECRET_FILE:-/opt/anchor/.secrets/anchor_sync_secret}"
  [ -r "$secret_file" ] || { echo "[alert] secret unreadable, alert not sent" >&2; return 0; }
  local body
  body=$(python3 -c 'import json,sys; print(json.dumps({"title":sys.argv[1],"message":sys.argv[2],"priority":int(sys.argv[3])}))' \
    "$title" "$message" "$priority") || return 0
  curl -sS -o /dev/null --max-time 20 \
    -H "X-Anchor-Sync-Secret: $(cat "$secret_file")" \
    -H "Content-Type: application/json" \
    -X POST --data "$body" \
    "${base}/api/ontime/ops-alert" \
    || echo "[alert] could not reach ${base}" >&2
  return 0
}
