#!/usr/bin/env bash
# Installs the merge train's cutter on THIS machine: the build worktree, the systemd user units and the 10-minute timer.
# The owner runs it once (docs/standards/ci-cd/merge-train.md, "Runbook"); nothing here runs in CI. It touches no GitHub.
set -euo pipefail

cutter_dir="$(git rev-parse --show-toplevel)"
base="$(sed -n 's/^base: *//p' "${cutter_dir}/config/train.yaml" | head -n 1)"
[[ -n ${base} ]] || { echo "❌ config/train.yaml names no base" >&2 && exit 1; }
build_dir="$(dirname "${cutter_dir}")/train-build"
units="${HOME}/.config/systemd/user"

# 1. The build worktree: where trains are merged. Never a person's worktree.
if [[ ! -d ${build_dir} ]]; then
  git -C "${cutter_dir}" fetch origin "${base}"
  git -C "${cutter_dir}" worktree add --detach "${build_dir}" "origin/${base}"
fi

# 2. The units, with this machine's two paths filled in.
mkdir -p "${units}"
for unit in fy-train.service fy-train-alarm.service fy-train.timer; do
  sed -e "s|@CUTTER_DIR@|${cutter_dir}|g" -e "s|@BUILD_DIR@|${build_dir}|g" "${cutter_dir}/scripts/train/systemd/${unit}" >"${units}/${unit}"
done
systemctl --user daemon-reload
systemctl --user enable --now fy-train.timer
echo "✅ installed. Next: bun scripts/train/train.ts tick --dry-run"
