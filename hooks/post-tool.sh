#!/bin/sh
LEASE_MINUTES=60
RENEW_EVERY_MINUTES=$((LEASE_MINUTES / 2))
WRITE_EVERY_MINUTES=5
input=$(cat)
hooks="$(dirname "$0")"
sid=$(printf '%s' "$input" | sed -n 's/.*"session_id" *: *"\([^"]*\)".*/\1/p' | head -n 1)
dir="${NAWABAN_BOARD_DIR:-$HOME/.nawaban/board}"
renewed="$dir/renewed/$sid"
written="$dir/progress-stamps/$sid"

no_board_here_yet() { [ -z "$sid" ] || [ ! -f "$dir/token" ]; }
within() { [ -n "$(find "$1" -mmin -"$2" 2>/dev/null)" ]; }

renew_in_background_stamping_only_on_success() {
  mkdir -p "$dir/renewed" || return 0
  (node "$hooks/../board/src/cli.ts" hook renew --session "$sid" && touch "$renewed") </dev/null >/dev/null 2>&1 &
}

write_progress_in_background() {
  (printf '%s' "$input" | node "$hooks/../board/src/cli.ts" hook progress) >/dev/null 2>&1 &
}

no_board_here_yet && exit 0
within "$renewed" "$RENEW_EVERY_MINUTES" || renew_in_background_stamping_only_on_success
within "$written" "$WRITE_EVERY_MINUTES" || write_progress_in_background
exit 0
