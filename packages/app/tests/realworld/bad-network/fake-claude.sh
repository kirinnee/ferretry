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
stty -ixon -icanon min 0 time 3
printf 'Fake Claude ready\n> '
n=0
buf=""
nl='
'
busy=0
beats=0
log="${dir}/fake.log"
note() { printf '%s %s\n' "$(date -u +%H:%M:%S)" "$1" >>"${log}"; }
note "started $* pid $$"
while :; do
  # A turn is running from the typed line until a reply that ends it stands in the transcript.
  if [ "${busy}" = 1 ]; then
    case "$(sed -n '$p' "${transcript}")" in
    *end_turn*)
      busy=0
      note 'turn ended'
      printf '\033[2J\033[HFake Claude ready\n> '
      ;;
    *)
      beats=$((beats + 1))
      printf '\033[2J\033[H✻ Working… (%ss · esc to interrupt)\n' "$((beats / 3 + 1))"
      ;;
    esac
  fi
  got="$(dd bs=65536 count=1 2>/dev/null; printf '.')"
  buf="${buf}${got%.}"
  [ "${got}" = "." ] || note "got $(printf '%s' "${got}" | tr '\000-\037' '~' | head -c 60)"
  [ -n "${buf}" ] || continue
  [ "${got}" = "." ] || continue
  case "${buf}" in *"${nl}" | *"$(printf '\023')") ;; *) continue ;; esac
  printf '\n'
  line="$(printf '%s' "${buf}" | tr -d '\023\030\033' | sed 's/\[20[01]~//g; s/\\/\\\\/g; s/"/\\"/g' | tr '\n' '\001' | sed 's/\x01*$//; s/\x01/\\n/g')"
  buf=""
  [ -n "${line}" ] || continue
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${line}" >>"${transcript}"
  case "${line}" in
  *"[attention check]"*)
    if [ -f "${dir}/quick" ]; then
      printf '{"type":"assistant","uuid":"fq%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"id":"m-fq%s","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Noted."}]}}\n' "${n}" "${sid}" "${at}" "${n}" >>"${transcript}"
      note 'attention check answered at once'
      printf '\033[2J\033[HFake Claude ready\n> '
      continue
    fi
    ;;
  esac
  busy=1
  beats=0
  note "turn began: $(printf '%s' "${line}" | head -c 90)"
done
exec sleep 600
