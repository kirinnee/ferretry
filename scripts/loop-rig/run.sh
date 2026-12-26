#!/bin/sh
# run.sh: real Claude Code + the made-up model + the rig, on a test server. Only the download of the program sees the internet: everything
# after it runs in a network of its own that has nothing but loopback, with the outside names on 127.0.0.1 as well.
set -u; umask 022 # the server gives new folders to the group too, and Ferretry starts no ferret in a home others can write to
# The second address on lo: with 127.0.0.1 alone the C library answers no name at all, not even localhost.
OUT=$(mktemp -d); export RIG_LOG=$OUT/model.jsonl
mkdir -p "$OUT/cc"; printf '{"name":"cc","private":true}' > "$OUT/cc/package.json"
(cd "$OUT/cc" && bun add @anthropic-ai/claude-code-linux-x64@2.1.353 2>&1 | tail -1)
C=$(find "$OUT/cc/node_modules/@anthropic-ai/claude-code-linux-x64" -name 'claude*' -type f -size +1M | head -1); chmod 755 "$C"; "$C" --version || exit 7
printf '127.0.0.1 localhost %s\n' "$(hostname)" api.anthropic.com claude.ai console.anthropic.com platform.claude.com statsig.anthropic.com downloads.claude.ai sentry.io registry.npmjs.org api.github.com github.com api.openai.com chatgpt.com ferretry-hosted-relay.kirinnee97.workers.dev | sed '2,$s/ localhost / /' > "$OUT/hosts"
B=$(cd .. && pwd)/rig-before-$$; git fetch -q origin "$RIG_BEFORE_SHA" && git worktree add -q --detach "$B" "$RIG_BEFORE_SHA" || exit 6
(cd "$B" && bun install --frozen-lockfile 2>&1 | tail -1); export RIG_BEFORE=$B; echo "the version before: $(git -C "$B" rev-parse HEAD)"
unshare --user --map-root-user --net --mount sh scripts/loop-rig/sealed.sh "$OUT" "$(id -u)" "$(id -g)" sh scripts/loop-rig/inside.sh "$OUT" "$C"; rc=$?
git worktree remove --force "$B"; rm -rf "$OUT"; exit $rc
