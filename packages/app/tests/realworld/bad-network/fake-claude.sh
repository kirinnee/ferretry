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
stty -ixon eol '^S'
printf 'Fake Claude ready\n> '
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
  line="$(printf '%s' "${typed%.}" | tr -d '\n\023\030')"
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  esc="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${esc}" >>"${transcript}"
  case "${line}" in
    ASK*)
      # A tool-permission dialog, as Claude Code draws it (docs/permission-prompts.md): nothing moves until ONE key (a digit, no Enter) is typed.
      printf '%s\n' '────────────────────────────────────────' ' Bash command' '' '   rm -rf ./garden-leaves' '   Clear the garden leaves' '' ' This command requires approval' '' ' Do you want to proceed?' ' ❯ 1. Yes' '   2. Yes, and don’t ask again for: rm -rf ./garden-leaves' '   3. No'
      stty -icanon min 1 time 0
      dd bs=1 count=1 >/dev/null 2>&1
      stty icanon eol '^S'
      # The dialog is gone from the screen, as a harness leaves it once the key is taken.
      printf '\033[2J\033[H'
      printf 'working\n> '
      continue
      ;;
  esac
  printf 'working\n> '
done
exec sleep 600
