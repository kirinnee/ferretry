#!/bin/bash
set -u
# The release before this one: a change of what an item stores is walked back to it.
BEFORE="${FY_GOING_BACK_TO:-335d93a51c8e8c478899687dc22b09b7db310889}"
OLD="$HOME/runs/gb-old-$$"
git fetch -q origin "$BEFORE" 2>&1 | tail -1
git worktree add -q --detach "$OLD" "$BEFORE" || {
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
