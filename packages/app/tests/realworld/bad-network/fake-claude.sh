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
stty -ixon eol '^S'
printf 'Fake Claude ready\n> '
n=0
while :; do
  # One typed line with whatever ended it; the "." keeps that ending, and stands alone once the input has closed.
  # THROWAWAY CHANGE (point 89 run): the shell's own read, so no child process (no `dd`) stands in the pane to be taken for work
  # that a move must not cut; a line still ends at Enter.
  IFS= read -r typed_line || break
  typed="${typed_line}."
  # The chord leaves the cursor on its line; Enter has moved it already.
  case "${typed}" in *"$(printf '\023')".) printf '\n' ;; esac
  line="$(printf '%s' "${typed%.}" | tr -d '\n\023\030')"
  # THROWAWAY (point 89 run): ONE certain typed line puts Claude's usage-limit dialog on the screen (a session limit, the frame of the
  # recorded fixture) and prints nothing after it, no prompt: the last line is the dialog's own. A new launch starts at its prompt.
  case "${line}" in
  *P89LIMIT*)
    cat <<'FRAME'

  ⎿  You've hit your session limit · resets 11pm

✻ Brewed for 3s · done 8:00 PM

❯ /rate-limit-options

────────────────────────────────────────────────────────────────────────────────
  What do you want to do?

  ❯ 1. Stop and wait for limit to reset
    2. Wait here, then continue automatically at 11pm
    3. Ask your admin for more usage

  Enter to confirm · Esc to cancel
FRAME
    continue
    ;;
  esac
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  esc="$(printf '%s' "${line}" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${esc}" >>"${transcript}"
  printf 'working\n> '
done
exec sleep 600
