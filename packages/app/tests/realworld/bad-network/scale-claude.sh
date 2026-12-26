#!/bin/sh
# TEST-ONLY stand-in for the `claude` TUI for the scale rig (never a real account, no network). Waits for typed lines like
# fake-claude.sh (a ready prompt, each typed line recorded as a user record). A typed line that starts with "work" turns it into a
# WORKING ferret: it prints, uses tools and ends turns for ever (records appended to its transcript, screen lines printed).
set -u
case "${1:-}" in --version | -v)
  echo "2.1.0 (Claude Code)"
  exit 0
  ;;
esac
sid=""
prev=""
for arg in "$@"; do
  case "${prev}" in --session-id | --resume) sid="${arg}" ;; esac
  prev="${arg}"
done
[ -n "${sid}" ] || sid="$(cat /proc/sys/kernel/random/uuid)"
config="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
dir="${config}/projects/$(pwd | sed 's/[^A-Za-z0-9]/-/g')"
mkdir -p "${dir}"
transcript="${dir}/${sid}.jsonl"
stty -ixon eol '^S'
printf 'Fake Claude ready\n> '
n=0
user() { # $1 = text
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "$1" >>"${transcript}"
}
tooluse() { # $1 = tool id
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"assistant","uuid":"fa%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"id":"msg-%s-%s","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"tu-%s","name":"Bash","input":{"command":"ls -la"}}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${n}" "${sid}" "$1" >>"${transcript}"
}
toolresult() { # $1 = tool id
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"user","uuid":"fr%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu-%s","content":"total 8 ok"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "$1" >>"${transcript}"
}
endturn() { # $1 = text
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"assistant","uuid":"fe%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"id":"msg-%s-%s","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${n}" "${sid}" "$1" >>"${transcript}"
}
while :; do
  typed="$(
    dd bs=65536 count=1 2>/dev/null
    printf '.'
  )"
  [ "${typed}" != "." ] || break
  case "${typed}" in *"$(printf '\023')".) printf '\n' ;; esac
  line="$(printf '%s' "${typed%.}" | tr -d '\n\023\030')"
  esc="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  user "${esc}"
  case "${line}" in
  rest*)
    endturn "noted"
    ;;
  work*)
    i=0
    while :; do
      i=$((i + 1))
      user "task ${i}: look at the build"
      printf '\n> task %s\n' "${i}"
      for k in 1 2 3; do
        sleep 2
        tooluse "${i}-${k}"
        printf '* Bash(ls -la)\n'
        sleep 1
        toolresult "${i}-${k}"
        printf '  total 8 ok\n'
      done
      sleep 1
      endturn "step ${i} is done and the build is green"
      printf 'step %s is done\n' "${i}"
      sleep 2
    done
    ;;
  esac
  printf 'working\n> '
done
exec sleep 600
