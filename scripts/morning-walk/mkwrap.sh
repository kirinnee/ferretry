#!/bin/sh
# mkwrap.sh <real claude> <port> <out file>: the wrapper the rig's `claude` shim execs (real program, made-up model address)
C=$1; PORT=$2; W=$3
{
  echo '#!/bin/sh'
  echo "PATH=$PATH"
  echo "export PATH ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"
  echo "case \"\${1:-}\" in --version|-v) exec $C \"\$@\";; esac"
  echo "printf '%s' '{\"hasCompletedOnboarding\":true,\"theme\":\"dark\",\"bypassPermissionsModeAccepted\":true,\"projects\":{\"'\"\$(pwd)\"'\":{\"hasTrustDialogAccepted\":true,\"hasCompletedProjectOnboarding\":true}}}' > \"\$CLAUDE_CONFIG_DIR/.claude.json\""
  echo "exec $C \"\$@\" --model claude-sonnet-5-5 --dangerously-skip-permissions"
} > "$W"
chmod 755 "$W"
