#!/usr/bin/env bash
# The real Claude Code's question for ONE made-up MCP tool call (tool `big`), raw pane at the sizes in MW_PROBE_SIZES (default 120x50 80x24),
# no daemon, no port. usage: mcp-probe.sh <outdir> ; env: MW_REAL_CLAUDE, MW_STANDIN, MW_SERVER (path of mcp-demo-server.ts)
set -u
out="${1:?outdir}"
mkdir -p "$out"
sock="mwmcp-$$"
home="$(mktemp -d /tmp/mw-mcp-home-XXXXXX)"
proj="$home/proj"
mkdir -p "$proj/.claude"
printf '{"hasCompletedOnboarding":true,"theme":"dark","numStartups":9,"projects":{"%s":{"hasTrustDialogAccepted":true,"allowedTools":[]}}}' "$proj" >"$home/.claude.json"
printf '{"permissions":{"ask":["mcp__demo__big"]},"enableAllProjectMcpServers":true}' >"$proj/.claude/settings.json"
printf '{"mcpServers":{"demo":{"command":"bun","args":["%s"]}}}' "$MW_SERVER" >"$proj/.mcp-dyn.json"
for size in ${MW_PROBE_SIZES:-120x50 80x24}; do
  cols="${size%x*}"
  rows="${size#*x}"
  tmux -L "$sock" kill-server 2>/dev/null
  tmux -L "$sock" new-session -d -x "$cols" -y "$rows" -c "$proj" env HOME="$home" FY_RELAY_DIRECTORY_ORIGIN=off MW_REAL_CLAUDE="$MW_REAL_CLAUDE" DISABLE_AUTOUPDATER=1 bun "$MW_STANDIN"
  sleep 12
  tmux -L "$sock" send-keys -t 0 'PERMIT-TOOL: mcp__demo__big ## {"a":"first","b":"second"}' Enter
  sleep 30
  tmux -L "$sock" capture-pane -p -t 0 >"$out/mcp-big-$size.txt"
  echo "== $size: $(grep -c . "$out/mcp-big-$size.txt") rows"
done
tmux -L "$sock" kill-server 2>/dev/null
echo done
