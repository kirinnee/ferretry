#!/usr/bin/env bash
# addtree.sh <key> <full-sha>: make $UT_TREES/wt-<key> (a git worktree of the server's ~/ferretry clone), bun-install it and generate. Heavy (an install):
# run it through remote.sh pinned to the same server, e.g.
#   FY_REMOTE_ON=3 FY_REMOTE_NOCACHE=1 FY_REMOTE_WEIGHT=6 /tmp/claude-1000/heavy/remote.sh upd-setup <any pushed sha> bash scripts/updtest/addtree.sh <key> <sha>
set -eu
key=$1; sha=$2
U=${UT_TREES:-/home/kirin/updtest}
W="$U/wt-$key"
cd "$HOME/ferretry"
if [ ! -d "$W" ]; then
  (flock 9; git fetch --quiet origin "$sha" && git worktree add --quiet --detach "$W" "$sha") 9>"$HOME/ferretry/.fy-git.lock"
fi
cd "$W"
echo "== $key $(git rev-parse HEAD)"
direnv allow . 2>&1
direnv exec . bun install --frozen-lockfile 2>&1 | tail -3
[ -x ./scripts/local/gen.sh ] && direnv exec . ./scripts/local/gen.sh 2>&1 | tail -2
echo "ADDTREE-DONE $key"
