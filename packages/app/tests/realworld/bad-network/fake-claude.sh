#!/bin/sh
# TEST-ONLY stand-in for the `claude` TUI (from the rig's, for the live test of the conversation). Never a real account, no network.
# More than the rig's: lines that come right after each other are ONE message; BUSY in a message starts a turn that is shown on the screen as
# Claude shows it, until FREE or Escape ends it; of a message with SPLIT in it only the first line is ever written down.
# The first line of this file is made bash by the test (it needs `read -t 0`).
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
busy="${dir}/busy"
esc="$(printf '\033')"
stop="$(printf '\023')"
stty -ixon eol '^S' eol2 '^['
printf 'Fake Claude ready\n\n\n> '
(
  s=0
  while [ -d "${dir}" ]; do
    sleep 1
    s=$((s + 1))
    if [ -s "${busy}" ]; then
      printf '\0337\033[2A\r\033[K✽ Pontificating… (%ss · ↓ %s tokens · esc to interrupt)\0338' "${s}" "$((s * 40))"
    fi
  done
) &
n=0
chunk() {
  dd bs=65536 count=1 2>/dev/null
  printf '.'
}
while :; do
  typed="$(chunk)"
  [ "${typed}" != "." ] || break
  whole="${typed%.}"
  quiet=0
  while [ "${quiet}" -lt 12 ]; do
    case "${whole}" in *"${stop}" | *"${esc}") break ;; esac
    sleep 0.1
    if read -r -t 0; then
      typed="$(chunk)"
      whole="${whole}${typed%.}"
      quiet=0
    else quiet=$((quiet + 1)); fi
  done
  case "${whole}" in *"${stop}"*) printf '\n' ;; esac
  case "${whole}" in *"${esc}"*) printf '' >"${busy}" ;; esac
  line="$(printf '%s' "${whole}" | tr -d '\023\030\033')"
  [ -n "${line}" ] || continue
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  case "${line}" in *SPLIT*) line="$(printf '%s' "${line}" | head -n 1)" ;; esac
  said="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g' | sed ':a;N;$!ba;s/\n/\\n/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${said}" >>"${transcript}"
  case "${line}" in *BUSY*) echo yes >"${busy}" ;; *FREE*) printf '' >"${busy}" ;; esac
  printf '\n\n> '
done
exec sleep 600
