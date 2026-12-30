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
# The pane's own credential (a made-up token of a throwaway home) is left beside the config, for a test that calls the agent
# tools AS this ferret; the daemon hands it to the pane only, and writes it nowhere else.
[ -z "${FY_SESSION_TOKEN:-}" ] || (umask 077 && printf '%s' "${FY_SESSION_TOKEN}" >"${config}/talk-token")
transcript="${dir}/${sid}.jsonl"
# The daemon sends to a busy pane with Ctrl+X Ctrl+S. On a plain terminal Ctrl+S stops all output, and the daemon then waits
# for a screen that never comes: here it ends the line, as Enter does.
stty -ixon -icanon min 1 time 0
printf 'Fake Claude ready\n> '
(
  was=0
  while :; do
    # The loop ends with the script, even when the script is killed without a trap: no stray process is left behind.
    kill -0 "$$" 2>/dev/null || exit 0
    if [ -f "${config}/busy" ]; then
      [ "$was" = 1 ] || printf '\r\033[KWorking (esc to interrupt)\n> '
      was=1
    else
      [ "$was" = 0 ] || printf '\033[2J\033[H> '
      was=0
    fi
    sleep 0.2
  done
) &
screen_loop=$!
trap 'kill "${screen_loop}" 2>/dev/null' EXIT
trap 'exit 0' HUP INT TERM
n=0
while :; do
  # One typed line with whatever ended it; the "." keeps that ending, and stands alone once the input has closed.
  stty min 1 time 0
  typed="$(
    dd bs=65536 count=1 2>/dev/null
    printf '.'
  )"
  [ "${typed}" != "." ] || break
  # A pasted text arrives in pieces, with its inner line breaks and the Enter that ends it: take everything that comes within a fifth of a second as ONE message.
  stty min 0 time 2
  while :; do
    more="$(
      dd bs=65536 count=1 2>/dev/null
      printf '.'
    )"
    [ "${more}" != "." ] || break
    typed="${typed%.}${more}"
  done
  # The chord leaves the cursor on its line; Enter has moved it already.
  case "${typed}" in *"$(printf '\023')".) printf '\n' ;; esac
  line="$(printf '%s' "${typed%.}" | sed 's/\x1b\[20[01]~//g' | tr -d '\023\030' | tr '\r' '\n')"
  [ -n "$(printf '%s' "${line}" | tr -d ' \n')" ] || continue
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '%s %s\n' "$(date +%s%3N)" "$(printf '%s' "${line}" | tr '\n' ' ')" >>"${config}/typed.log"
  esc="$(printf '%s' "${line}" | sed ':a;N;$!ba;s/\\/\\\\/g;s/"/\\"/g;s/\n/\\n/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${esc}" >>"${transcript}"
  printf 'working\n> '
done
# Not `exec`: the shell stays, so its trap ends the screen loop with it.
sleep 600
