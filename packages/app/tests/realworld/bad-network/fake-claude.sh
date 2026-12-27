#!/bin/sh
# TEST-ONLY stand-in for the `claude` TUI, for the bad-network rig's chat rows. Never a real account, no network.
#
# A ferret a person can send to needs two things from its harness: a prompt the daemon reads as ready (`> ` at column 0,
# redrawn after every line), and a transcript at the path the daemon proved for this launch
# (<CLAUDE_CONFIG_DIR>/projects/<cwd, every non-alphanumeric as '-'>/<session id>.jsonl). Each typed line is recorded as a
# user message (Enter, or Claude's send-now chord Ctrl+X Ctrl+S) and nothing more is said: the rig's "talking ferret" writes its own reply lines (`talk.ts`), at the moment
# and size a measurement needs.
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
{ printf '%s\n' "$*"; cat "${config}/CLAUDE.md"; } >"${dir}/argv-$(date +%s).txt" 2>&1
transcript="${dir}/${sid}.jsonl"
# The daemon sends to a busy pane with Ctrl+X Ctrl+S. On a plain terminal Ctrl+S stops all output, and the daemon then waits
# for a screen that never comes: here it ends the line, as Enter does.
stty -ixon -icanon -echo min 0 time 3
# Bracketed paste, as the real one: several lines are drawn as Claude's chip, one line as itself.
printf '\033[?2004hFake Claude ready\n> '
pastes=0
drawn=""
n=0
buf=""
nl='
'
while :; do
  got="$(dd bs=65536 count=1 2>/dev/null; printf '.')"
  buf="${buf}${got%.}"
  [ -n "${buf}" ] || continue
  [ "${got}" = "." ] || continue
  case "${buf}" in *"${nl}" | *"$(printf '\023')") ;; *)
    [ "${buf}" = "${drawn}" ] && continue
    drawn="${buf}"
    shown="$(printf '%s' "${buf}" | tr -d '\033\030\033' | sed 's/\[20[01]~//g')"
    breaks="$(printf '%s' "${shown}" | tr -cd '\n' | tr '\n' 'x')"
    if [ -n "${breaks}" ]; then pastes=$((pastes + 1)); shown="[Pasted text #${pastes} +${#breaks} lines]"; fi
    printf '\r\033[K> %s' "${shown}"
    continue ;;
  esac
  printf '\n'
  line="$(printf '%s' "${buf}" | tr -d '\023\030\033' | sed 's/\[20[01]~//g; s/\\/\\\\/g; s/"/\\"/g' | tr '\n' '\001' | sed 's/\x01*$//; s/\x01/\\n/g')"
  buf=""
  drawn=""
  [ -n "${line}" ] || continue
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${line}" >>"${transcript}"
  printf 'working\n> '
done
exec sleep 600
