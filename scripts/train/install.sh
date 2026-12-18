#!/usr/bin/env bash
# Provision two reserved linked worktrees before enabling the unattended cutter. No GitHub writes.
set -euo pipefail

source_dir="$(git rev-parse --show-toplevel)"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
base="$(sed -n 's/^base: *//p' "${source_dir}/config/train.yaml" | head -n 1)"
[[ -n ${base} ]] || {
  echo "❌ config/train.yaml names no base" >&2
  exit 1
}
reserved="$(dirname "${common}")/.worktrees"
cutter_dir="${reserved}/train-cutter"
build_dir="${reserved}/train-build"
units="${HOME}/.config/systemd/user"

git -C "${source_dir}" fetch origin "${base}"
reserve() {
  local path="$1" role="$2" git_dir
  if [[ ! -e ${path} ]]; then
    git -C "${source_dir}" worktree add --detach "${path}" "origin/${base}"
    git_dir="$(git -C "${path}" rev-parse --absolute-git-dir)"
    printf "%s\n" "${role}" >"${git_dir}/fy-train-role"
  fi
  [[ -f ${path}/.git ]] &&
    [[ $(git -C "${path}" rev-parse --show-toplevel) == "${path}" ]] &&
    [[ $(git -C "${path}" rev-parse --path-format=absolute --git-common-dir) == "${common}" ]] ||
    {
      echo "❌ ${path} is not a linked worktree of this repository" >&2
      exit 1
    }
  git_dir="$(git -C "${path}" rev-parse --absolute-git-dir)"
  [[ -f ${git_dir}/fy-train-role && $(cat "${git_dir}/fy-train-role") == "${role}" ]] ||
    {
      echo "❌ ${path} is not reserved for the train (${role})" >&2
      exit 1
    }
}
reserve "${cutter_dir}" cutter
reserve "${build_dir}" build
if git -C "${cutter_dir}" symbolic-ref -q HEAD >/dev/null || [[ -n $(git -C "${cutter_dir}" status --porcelain) ]]; then
  echo "❌ the reserved cutter must be detached and clean" >&2
  exit 1
fi
git -C "${cutter_dir}" merge-base --is-ancestor HEAD "origin/${base}" ||
  {
    echo "❌ the cutter must run a proved commit from the configured base" >&2
    exit 1
  }
[[ -f ${cutter_dir}/scripts/train/train.ts ]] ||
  {
    echo "❌ the cutter must land on the configured base before installation" >&2
    exit 1
  }

# Install dependencies in the reserved code checkout, never execute the timer from the caller checkout.
cd "${cutter_dir}"
direnv allow .
direnv exec . bun install --frozen-lockfile
mkdir -p "${units}"
for unit in fy-train.service fy-train-alarm.service fy-train.timer; do
  sed -e "s|@CUTTER_DIR@|${cutter_dir}|g" -e "s|@BUILD_DIR@|${build_dir}|g" \
    "${cutter_dir}/scripts/train/systemd/${unit}" >"${units}/${unit}"
done
systemctl --user daemon-reload
systemctl --user enable --now fy-train.timer
echo "✅ installed from ${cutter_dir}. Next: cd ${cutter_dir} && bun scripts/train/train.ts tick --dry-run"
