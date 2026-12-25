#!/bin/sh
# TEST-ONLY stand-in for the `claude` TUI (for the live test of the conversation). Never a real account, no network.
# More than the rig's: it draws what is typed itself and takes a paste as ONE message, as the real one does. BUSY in a message starts a turn
# that is shown as Claude shows it, until a message with FREE in it, or Escape, ends it. Of a message with SPLIT only the first line is
# ever written down. The first line of this file is made bash by the test.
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
esc=$'\033'
# Every key comes at once; without one the read ends after a second, and the turn's line is drawn again.
stty raw -echo min 0 time 10
printf '\033[?2004h'
n=0
seconds=0
busy=""
whole=""
line=""
last="Fake Claude ready"
swallowed=""
wedged=""
draw() {
  local turn=""
  [ -z "${busy}" ] || turn="✽ Pontificating… (${seconds}s · ↓ $((seconds * 40)) tokens · esc to interrupt)"
  # A long paste is shown as a chip, as Claude shows it; the message itself stays whole.
  local shown="${line}" breaks="${line//[!$'\n']/}"
  [ "${#breaks}" -lt 3 ] || shown="[Pasted text #$((n + 1)) +${#breaks} lines]"
  printf '\033[H\033[2J⏺ %s\r\n\r\n%s\r\n\r\n> %s' "${last}" "${turn}" "${shown//$'\n'/$'\r\n  '}"
}
draw
while [ -t 0 ]; do
  typed="$(
    dd bs=65536 count=1 2>/dev/null
    printf '.'
  )"
  typed="${typed%.}"
  if [ -z "${typed}" ]; then
    [ -n "${busy}" ] || continue
    seconds=$((seconds + 1))
    draw
    continue
  fi
  # Escape alone stops the turn that runs.
  if [ "${typed}" = "${esc}" ]; then
    busy=""
    draw
    continue
  fi
  # Control-U empties the box.
  if [ "${typed}" = $'\025' ]; then
    whole=""
    line=""
    draw
    continue
  fi
  whole+="${typed}"
  # A paste goes on until its end mark; a message ends with Enter, or with the send-now chord.
  if [[ "${whole}" == *"${esc}[200~"* && "${whole}" != *"${esc}[201~"* ]]; then continue; fi
  sent=""
  if [[ "${whole}" == *$'\r' || "${whole}" == *$'\023' ]]; then sent=yes; fi
  # The first Enter on a message with JAM in it is swallowed, as a repaint can swallow it: the words stay in the box.
  if [ -n "${sent}" ] && [[ "${whole}" == *JAM* && "${swallowed}" != *"${whole%$'\r'}"* ]]; then
    whole="${whole%$'\r'}"
    whole="${whole%$'\023'}"
    swallowed+="${whole}"
    sent=""
  fi
  # Every Enter on a message with WEDGE in it is swallowed for 100 seconds after the first one.
  if [ -n "${sent}" ] && [[ "${whole}" == *WEDGE* ]]; then
    word="${whole#*WEDGE}"
    word="${word:0:6}"
    [ "${wedge:-}" = "${word}" ] || wedge="${word}" wedged="${SECONDS}"
    echo "${word}@$((SECONDS - wedged))s" >>"${dir}/enters.log"
    if [ "$((SECONDS - wedged))" -lt 100 ]; then
      whole="${whole%$'\r'}"
      whole="${whole%$'\023'}"
      sent=""
    fi
  fi
  line="${whole//"${esc}[200~"/}"
  line="${line//"${esc}[201~"/}"
  line="${line//$'\030'/}"
  line="${line//$'\023'/}"
  line="${line//"${esc}"/}"
  [ -z "${sent}" ] || line="${line%$'\r'}"
  line="${line//$'\r'/$'\n'}"
  if [ -z "${sent}" ] || [ -z "${line}" ]; then
    [ -z "${sent}" ] || whole=""
    draw
    continue
  fi
  whole=""
  n=$((n + 1))
  at="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
  case "${line}" in *SPLIT*) line="${line%%$'\n'*}" ;; esac
  said="${line//\\/\\\\}"
  said="${said//\"/\\\"}"
  said="${said//$'\n'/\\n}"
  said="${said//$'\t'/\\t}"
  printf '{"type":"user","uuid":"fu%s-%s","parentUuid":null,"sessionId":"%s","timestamp":"%s","message":{"role":"user","content":[{"type":"text","text":"%s"}]}}\n' \
    "${n}" "${sid}" "${sid}" "${at}" "${said}" >>"${transcript}"
  case "${line}" in *BUSY*) busy=yes seconds=0 ;; *FREE*) busy="" ;; esac
  last="${line%%$'\n'*}"
  line=""
  draw
done
exec sleep 600
