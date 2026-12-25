#!/bin/sh
# TEST-ONLY stand-in for the `claude` TUI (a copy of the rig's, for the live test of the conversation). Never a real account, no network.
# More than the rig's: a pasted message of several lines is ONE message, and a message with BUSY in it starts a turn that is shown on the
# screen as Claude shows it, until one with FREE in it, or Escape, ends it.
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
stty -ixon eol '^S'
printf '\033[?2004h'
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
whole=""
while :; do
  typed="$(
    dd bs=65536 count=1 2>/dev/null
    printf '.'
  )"
  [ "${typed}" != "." ] || break
  whole="${whole}${typed%.}"
  # A paste goes on until its end mark, however many lines it has.
  case "${whole}" in *"${esc}[200~"*) case "${whole}" in *"${esc}[201~"*) ;; *) continue ;; esac ;; esac
  case "${whole}" in *"$(printf '\023')"*) printf '\n' ;; esac
  line="$(printf '%s' "${whole}" | sed "s/${esc}\[20[01]~//g" | tr -d '\023\030')"
  whole=""
  case "${line}" in *"${esc}"*) printf '' >"${busy}" ;; esac
  line="$(printf '%s' "${line}" | tr -d '\033')"
  [ -n "${line}" ] || { printf '\n\n> '; continue; }
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  said="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g' | sed ':a;N;$!ba;s/\n/\\n/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${said}" >>"${transcript}"
  case "${line}" in *BUSY*) echo yes >"${busy}" ;; *FREE*) printf '' >"${busy}" ;; esac
  printf '\n\n> '
done
exec sleep 600
