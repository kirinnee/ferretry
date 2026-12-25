#!/bin/bash
# run-says.sh <tar> <sha> [<sha>...] (geary) — what the daemon of each build says about loops, board, agenda, topics, on a copy of the filled home.
set -u
TAR=$1
shift
OUT="$HOME/runs/topics-home/says-$$"
mkdir -p "$OUT/src"
tar -C "$OUT/src" -xf "$TAR"
trees=""
for sha in "$@"; do
  dir="$HOME/runs/tw-old-$sha"
  [ -d "$dir" ] || dir="$HOME/runs/tw-new-$sha"
  if [ ! -d "$dir" ]; then
    dir="$HOME/runs/tw-new-$sha"
    git fetch -q origin "$sha"
    git worktree add -q --detach "$dir" "$sha"
    (
      cd "$dir" && bun install --frozen-lockfile 2>&1 | tail -1
      ./scripts/local/gen.sh 2>&1 | tail -1
    )
  fi
  trees="$trees,$dir"
done
CI=true bun scripts/test/topics-walk/says.ts --builds "${trees#,}" --home "$OUT/src/fy-home" --out "$OUT/copy" --ids loops,board,agenda,topics,warden
