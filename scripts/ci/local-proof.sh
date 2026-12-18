#!/usr/bin/env bash
set -euo pipefail

# `task ci:prove`: prove the head commit on THIS machine and record the proof in the commit.
#
# What it does (docs/standards/ci-cd, "Local proof"; the doctrine is docs/standards/ci-cd/merge-train.md):
#   1. refuses a dirty tree - the proof is of a commit, not of a working copy;
#   2. runs every pre-commit hook on the files changed since the base, then the SCOPED unit set exactly as CI would
#      scope it (`scope.ts --list`: same allowlist, any doubt is FULL);
#   3. on success adds ONE `Local-Proof:` trailer for the head's tree: by amending the head commit (the tree stays), or,
#      when the head is already pushed, in an empty `chore(proof): local proof` commit so no history is rewritten.
#
# Ready CI's `local-proof` job reads that trailer (scripts/ci/local-proof-check.ts); this script and that check share the
# one parser and formatter. It is accountability and a cost guard, not a security boundary.
#
# Inputs: FY_PROOF_BASE (default origin/rebuild/5.0-after), FY_PROOF_FORM (amend|empty, default: by whether the head is
# already pushed), FY_SESSION_ID (the `by=` field; default user@host).

base="${FY_PROOF_BASE:-origin/rebuild/5.0-after}"
root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# 1. A proof is of a commit.
if [[ -n "$(git status --porcelain)" ]]; then
  echo "❌ the working tree has changes; commit or stash them first (a proof is of a commit, not of a working copy)" >&2
  git status --short >&2
  exit 1
fi

git rev-parse --verify --quiet "${base}^{commit}" >/dev/null ||
  { echo "❌ ${base} is not known here; run: git fetch origin rebuild/5.0-after" >&2 && exit 1; }
[[ -n "$(git rev-list --max-count=1 "${base}..HEAD")" ]] ||
  { echo "❌ HEAD adds nothing to ${base}; there is nothing to prove" >&2 && exit 1; }

tree="$(git rev-parse 'HEAD^{tree}')"
if bun scripts/ci/local-proof-check.ts check --base "${base}" >/dev/null 2>&1; then
  echo "✅ tree ${tree} already carries a valid local proof; push it"
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# 2a. Every hook on the files this branch changed.
echo "📝 hooks: pre-commit run --from-ref ${base} --to-ref HEAD"
pre-commit run --from-ref "${base}" --to-ref HEAD --show-diff-on-failure ||
  { echo "❌ a hook failed; fix it, commit, and run task ci:prove again" >&2 && exit 1; }

# 2b. The scoped unit set. A list that cannot be computed is a failure, never an empty run.
bun scripts/ci/scope.ts --list --base "${base}" --head HEAD >"${work}/list" ||
  { echo "❌ scope.ts --list failed; no proof can be recorded without the list" >&2 && exit 1; }
mapfile -t listed <"${work}/list"
[[ ${#listed[@]} -gt 0 ]] ||
  { echo "❌ scope.ts --list printed no test file; refusing to record a proof of nothing" >&2 && exit 1; }
echo "📝 unit: ${#listed[@]} test files (the set CI scopes for this branch)"
# 2c. ONE bun process PER UNIT GROUP, as CI's Quick runs them (config/test-groups.json; the owner is the first group whose
# prefix matches: scripts/ci/test-group-owners.ts, the rule group-files.sh uses). One process for the whole list was not
# what CI proves: a file that leaves a global behind (a registered DOM, its fetch or WebSocket) broke files in OTHER
# groups that CI never runs beside it, so a full-scope proof failed here on a tree CI passes.
printf '%s\n' "${listed[@]}" | bun scripts/ci/test-group-owners.ts unit >"${work}/owners" ||
  { echo "❌ test-group-owners.ts failed; no proof can be recorded without the groups" >&2 && exit 1; }
orphans="$(awk -F'\t' '$2 == "" { print $1 }' "${work}/owners")"
[[ -z ${orphans} ]] || { echo "❌ no unit test group owns: ${orphans//$'\n'/, } (config/test-groups.json)" >&2 && exit 1; }
mapfile -t groups < <(jq -r '.unit[].name' config/test-groups.json)
tests=0
nfiles=0
grouped=0
for group in "${groups[@]}"; do
  files=()
  while IFS=$'\t' read -r file owners; do
    [[ ${owners%%,*} == "${group}" ]] && files+=("./${file}")
  done <"${work}/owners"
  [[ ${#files[@]} -eq 0 ]] && continue
  grouped=$((grouped + ${#files[@]}))
  echo "📝 unit group ${group}: ${#files[@]} files, one process"
  ./scripts/test/swept.sh bun test --config=bunfig.unit.toml "${files[@]}" 2>&1 | tee "${work}/unit-${group}.log" ||
    { echo "❌ a unit test failed in group ${group}; fix it, commit, and run task ci:prove again" >&2 && exit 1; }
  # `bun test` prints "Ran N tests across M files"; a log that does not say so is not a pass.
  ran="$(grep -E '^Ran [0-9]+ tests? across [0-9]+ files?' "${work}/unit-${group}.log" | tail -n 1 || true)"
  [[ -n ${ran} ]] ||
    { echo "❌ unit group ${group} printed no 'Ran N tests across M files' line; no proof recorded" >&2 && exit 1; }
  ran_files="$(sed -E 's/^Ran [0-9]+ tests? across ([0-9]+) files?.*/\1/' <<<"${ran}")"
  # Bun exits 0 and reports fewer files when it was handed a path it ignored or could not find: that is not a proof.
  [[ ${ran_files} -eq ${#files[@]} ]] ||
    { echo "❌ unit group ${group} was given ${#files[@]} files but bun ran ${ran_files}; no proof recorded" >&2 && exit 1; }
  tests=$((tests + $(sed -E 's/^Ran ([0-9]+) tests? across .*/\1/' <<<"${ran}")))
  nfiles=$((nfiles + ran_files))
done
[[ ${grouped} -eq ${#listed[@]} ]] ||
  { echo "❌ the unit groups ran ${grouped} of ${#listed[@]} listed files; no proof recorded" >&2 && exit 1; }

# 3. Record. The trailer is built from the head as it is NOW (the tree does not change in either form).
by="${FY_SESSION_ID:-$(id -un)@$(hostname -s)}"
by="${by//[[:space:]]/_}"
trailer="$(bun scripts/ci/local-proof-check.ts trailer --base "${base}" --unit "pass:${nfiles}/${tests}" --by "${by}")"

form="${FY_PROOF_FORM:-}"
if [[ -z ${form} ]]; then
  branch="$(git rev-parse --abbrev-ref HEAD)"
  form=amend
  # Already pushed (the remote branch holds HEAD): an amend would need a force push, so add an empty commit instead.
  if git rev-parse --verify --quiet "refs/remotes/origin/${branch}" >/dev/null &&
    git merge-base --is-ancestor HEAD "refs/remotes/origin/${branch}"; then
    form=empty
  fi
fi
case "${form}" in
amend) git commit --amend --no-edit --trailer "Local-Proof: ${trailer}" ;;
empty) git commit --allow-empty -m "chore(proof): local proof" --trailer "Local-Proof: ${trailer}" ;;
*) echo "❌ FY_PROOF_FORM must be amend or empty, not ${form}" >&2 && exit 2 ;;
esac

bun scripts/ci/local-proof-check.ts check --base "${base}"
echo "✅ local proof recorded (${form}); push the branch"
