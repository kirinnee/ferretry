#!/usr/bin/env bash
# ONE real Claude Code run that STANDS at a made-up subscription limit until the reset (150 s), then what does it do by itself?
# usage: limit-wait.sh <outdir> ; env: MW_REAL_CLAUDE, MW_STANDIN
set -u
out="${1:?outdir}"
mkdir -p "$out"
sock="mwlimitw-$$"
home="$(mktemp -d /tmp/mw-limitw-home-XXXXXX)"
proj="$home/proj"
mkdir -p "$proj"
printf '{"hasCompletedOnboarding":true,"theme":"dark","numStartups":9,"projects":{"%s":{"hasTrustDialogAccepted":true,"allowedTools":[]}}}' "$proj" >"$home/.claude.json"
tmux -L "$sock" new-session -d -x 120 -y 24 -c "$proj" env HOME="$home" FY_RELAY_DIRECTORY_ORIGIN=off MW_REAL_CLAUDE="$MW_REAL_CLAUDE" MW_LIMIT=1 MW_LIMIT_RESET_S=150 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_OAUTH_TOKEN=made-up-oauth-token bun "$MW_STANDIN"
sleep 12
t0=$(date +%s)
tmux -L "$sock" send-keys -t 0 'hello there' Enter
for step in 20 45 75 105 135 165 195 225 255 300 345; do
  now=$(($(date +%s) - t0))
  [ "$step" -gt "$now" ] && sleep $((step - now))
  {
    echo "=== +${step}s $(date -u +%T)Z"
    tmux -L "$sock" capture-pane -p -t 0 | grep -v '^$'
  } >>"$out/limit-wait-120x24.txt"
done
cp "$home"/.claude/projects/*/*.jsonl "$out/" 2>/dev/null
tmux -L "$sock" kill-server 2>/dev/null
echo done
