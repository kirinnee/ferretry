#!/bin/bash
set -u
OLD="$HOME/runs/gb-old-$$"
git fetch -q origin 0cea98bb65 2>&1 | tail -1
git worktree add -q --detach "$OLD" 0cea98bb65 || {
  echo "NO OLD CHECKOUT"
  exit 5
}
trap 'git worktree remove --force "$OLD" >/dev/null 2>&1' EXIT
(cd "$OLD" && bun install --frozen-lockfile 2>&1 | tail -3) || {
  echo "OLD INSTALL FAILED"
  exit 6
}
echo "old head: $(git -C "$OLD" rev-parse HEAD)"
CI=true bun scripts/test/going-back/going-back.ts "$OLD" "$@"
code=$?
echo "going-back exit: $code"
exit "$code"
