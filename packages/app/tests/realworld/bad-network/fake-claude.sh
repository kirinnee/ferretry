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
transcript="${dir}/${sid}.jsonl"
# The daemon sends to a busy pane with Ctrl+X Ctrl+S. On a plain terminal Ctrl+S stops all output, and the daemon then waits
# for a screen that never comes: here it ends the line, as Enter does.
# Escape (the voice stops a working ferret with it) ends a line too: this ferret is one that goes on working.
stty -ixon eol '^S' eol2 '^['
printf 'Fake Claude ready\n> '
n=0
# The end of the work: a file, never a key in the pane.
(
  while sleep 0.2; do
    if [ -e "${dir}/walk-ask" ]; then
      rm -f "${dir}/walk-ask"
      printf '\033[2J\033[H⏺ Bash(rm -rf build)\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don’t ask again for rm commands\n   3. No, and tell Claude what to do differently (esc)\n'
    fi
    [ -e "${dir}/walk-free" ] || continue
    rm -f "${dir}/walk-free" "${dir}/walk-busy"
    printf '\033[2J\033[Hdone\n> '
  done
) </dev/null &
n=0
while :; do
  # One typed line with whatever ended it; the "." keeps that ending, and stands alone once the input has closed.
  typed="$(
    dd bs=65536 count=1 2>/dev/null
    printf '.'
  )"
  [ "${typed}" != "." ] || break
  # The chord leaves the cursor on its line; Enter has moved it already.
  case "${typed}" in *"$(printf '\023')".) printf '\n' ;; esac
  line="$(printf '%s' "${typed%.}" | tr -d '\n\023\030\033')"
  if [ -n "${line}" ]; then
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  esc="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${esc}" >>"${transcript}"
  fi
  case "${line}" in *WALK-BUSY*) : >"${dir}/walk-busy" ;; esac
  if [ -e "${dir}/walk-busy" ]; then
    # The frame of a working Claude: its status, the box between two rules, the footer; the cursor stands in the box.
    printf '\r\033[J\n✽ Pontificating… (42s · ↓ 3.1k tokens · esc to interrupt)\n\n──────────────────────────────────────────────────────────────────────────────\n❯ \n──────────────────────────────────────────────────────────────────────────────\n  ⏸ manual mode on · esc to interrupt\033[2A\033[3G'
  else
    printf 'done\n> '
  fi
done
exec sleep 600
