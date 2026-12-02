#!/bin/sh
input=$(cat)
hooks="$(cd "$(dirname "$0")" && pwd)"
. "$hooks/orchestrator.sh"

route=$(node "$hooks/route.mjs" "$(repository_the_session_is_in "$input")" 2>/dev/null)

is_the_orchestrator "$input" "${route#* }" || exit 0
said=$(printf '%s' "$input" | node "$hooks/../board/src/cli.ts" hook ask-guard 2>/dev/null)
[ -z "$said" ] || printf '%s\n' "$said"
case $said in *'"decision":"block"'*) blocked=true ;; *) blocked=false ;; esac
printf '{"at":"%s","hook":"ask-guard","blocked":%s,"repo":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)" "$blocked" "${route#* }" 2>/dev/null >>"$board_dir/counts.jsonl" || true
exit 0
