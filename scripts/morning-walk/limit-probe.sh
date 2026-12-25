#!/usr/bin/env bash
# What does the REAL Claude Code draw when its (made-up) model server refuses with a subscription limit? One tmux pane per case, raw capture.
# usage: limit-probe.sh <outdir> ; env: MW_REAL_CLAUDE (path of claude), MW_STANDIN (path of standin.ts)
set -u
out="${1:?outdir}"
mkdir -p "$out"
sock="mwlimit-$$"
home="$(mktemp -d /tmp/mw-limit-home-XXXXXX)"
proj="$home/proj"
mkdir -p "$proj"
printf '{"hasCompletedOnboarding":true,"theme":"dark","numStartups":9,"projects":{"%s":{"hasTrustDialogAccepted":true,"allowedTools":[]}}}' "$proj" >"$home/.claude.json"
for case in ${MW_PROBE_CASES:-oauth apikey}; do
  for size in ${MW_PROBE_SIZES:-120x24 80x24}; do
    cols="${size%x*}"
    rows="${size#*x}"
    tmux -L "$sock" kill-server 2>/dev/null
    envs=(HOME="$home" FY_RELAY_DIRECTORY_ORIGIN=off MW_REAL_CLAUDE="$MW_REAL_CLAUDE" MW_LIMIT=1 MW_LIMIT_KIND="${MW_LIMIT_KIND:-five_hour}" DISABLE_AUTOUPDATER=1)
    if [ "$case" = oauth ]; then envs+=(CLAUDE_CODE_OAUTH_TOKEN=made-up-oauth-token); else envs+=(ANTHROPIC_AUTH_TOKEN=made-up-key); fi
    tmux -L "$sock" new-session -d -x "$cols" -y "$rows" -c "$proj" env "${envs[@]}" bun "$MW_STANDIN"
    sleep 12
    tmux -L "$sock" send-keys -t 0 'hello there' Enter
    sleep 25
    tmux -L "$sock" capture-pane -p -t 0 >"$out/limit-$case-$size.txt"
    echo "== $case $size: $(grep -c . "$out/limit-$case-$size.txt") rows"
    cp "$home"/.claude/projects/*/*.jsonl "$out/" 2>/dev/null
  done
done
tmux -L "$sock" kill-server 2>/dev/null
echo done
