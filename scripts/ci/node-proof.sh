#!/usr/bin/env bash
set -uo pipefail
#
# `node-proof.sh`: what a tree node proves on a test server (docs/standards/ci-cd, "Affected selection").
#
# A node used to prove "the touched packages" by hand, one ad hoc script per node. This runs the test files its change can
# reach, in every tier, and no others: the selection is scripts/ci/affected.ts (file level, fail-closed: a doubt or a path it
# cannot place runs the whole tier). The root still runs the full set; this is what lets the node skip the rest.
#
#   node-proof.sh --base <ref> [--head <ref>] [--tiers unit,int,sit,scripts] [--dry-run]
#
#   --base   the ref the node branches from (its tree/<n>/... base); required, there is no default to guess.
#   --head   default HEAD.
#   --tiers  default every tier. `sit` runs in process (SIT_DRIVER=inprocess); the compiled-binary SIT stays the root's.
#   --dry-run  print the selection and the files per tier, run nothing.
#
# Every tier runs even when an earlier one failed (fail-late, one report), and a tier that ran fewer files than it was handed
# fails: Bun exits 0 when it ignores a path. Exit 0 only when every tier passed. Run on a server through remote.sh, e.g.
#   /tmp/claude-1000/heavy/remote.sh <lane> <sha> scripts/ci/node-proof.sh --base origin/<base>
# Needs the dependencies installed and the generated registries built (`bun install --frozen-lockfile`, `scripts/local/gen.sh`).

base=""
head="HEAD"
tiers="unit,int,sit,scripts"
dry_run=0
while [[ $# -gt 0 ]]; do
  case "$1" in
  --base) base="${2:?--base needs a ref}" && shift 2 ;;
  --head) head="${2:?--head needs a ref}" && shift 2 ;;
  --tiers) tiers="${2:?--tiers needs a list}" && shift 2 ;;
  --dry-run) dry_run=1 && shift ;;
  *) echo "❌ unknown argument $1 (usage: $0 --base <ref> [--head <ref>] [--tiers unit,int,sit,scripts] [--dry-run])" >&2 && exit 2 ;;
  esac
done
[[ -n ${base} ]] || { echo "❌ --base <ref> is required: the node's base is not guessed" >&2 && exit 2; }

# Tests run offline, as scripts/ci/test.sh runs them.
export FY_MODEL_CATALOG="${FY_MODEL_CATALOG:-off}"
export FY_LOCAL_MODELS="${FY_LOCAL_MODELS:-off}"
export FY_RELAY_DIRECTORY_ORIGIN="${FY_RELAY_DIRECTORY_ORIGIN:-off}"
export FY_UPDATE_CHECK="${FY_UPDATE_CHECK:-off}"

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}" || exit 1
# The diff, the graph and Bun must describe one tree. Ref aliases with the same tree are safe; another tree is not.
head_tree="$(git rev-parse --verify "${head}^{tree}" 2>/dev/null)" || { echo "❌ head tree does not match: cannot resolve ${head}" >&2 && exit 1; }
checkout_tree="$(git rev-parse --verify 'HEAD^{tree}')" || exit 1
[[ ${head_tree} == "${checkout_tree}" ]] || { echo "❌ head tree does not match the checkout; select and run the same tree" >&2 && exit 1; }
tracked="$(git status --porcelain --untracked-files=no)" || exit 1
[[ -z ${tracked} ]] || { echo "❌ tracked changes prevent proving the checkout tree" >&2 && exit 1; }
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

# The selection, read ONCE (reading the repository is the slow part): `sel/<tier>.list` per tier and `sel/summary`. Exit 3 means even the
# enumeration failed (a FULL with no list): refuse, never read it as "nothing to run".
sel="${work}/sel"
if ! bun scripts/ci/affected.ts --write "${sel}" --base "${base}" --head "${head}"; then
  echo "❌ affected.ts could not enumerate the tests; no node proof can be recorded" >&2
  exit 1
fi
cp "${sel}/summary" "${work}/summary"
cat "${work}/summary"
{
  echo "### Node proof (affected selection)"
  echo '```'
  cat "${work}/summary"
  echo '```'
} >>"${GITHUB_STEP_SUMMARY:-/dev/null}"

declare -A status
failed=0
note() { printf '%s\n' "$*" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

# run_files <label> <bun-args...> -- <file>...: one bun process, checked to have run every file it was handed.
run_files() {
  local label="$1"
  shift
  local args=()
  while [[ $1 != "--" ]]; do
    args+=("$1")
    shift
  done
  shift
  local files=("$@")
  local log="${work}/${label//[^A-Za-z0-9._-]/_}.log"
  note "📝 ${label}: ${#files[@]} files, one process"
  ./scripts/test/swept.sh bun test "${args[@]}" "${files[@]}" 2>&1 | tee "${log}"
  local rc=${PIPESTATUS[0]}
  [[ ${rc} -eq 0 ]] || { note "❌ ${label}: bun exited ${rc}" && return 1; }
  local ran
  ran="$(grep -E '^Ran [0-9]+ tests? across [0-9]+ files?' "${log}" | tail -n 1 || true)"
  [[ -n ${ran} ]] || { note "❌ ${label}: printed no 'Ran N tests across M files' line" && return 1; }
  local ran_files
  ran_files="$(sed -E 's/^Ran [0-9]+ tests? across ([0-9]+) files?.*/\1/' <<<"${ran}")"
  [[ ${ran_files} -eq ${#files[@]} ]] || { note "❌ ${label}: handed ${#files[@]} files, bun ran ${ran_files}" && return 1; }
  note "✅ ${label}: ${ran}"
}

# run_grouped <unit|int>: the tier's selected files, one bun process per test group (config/test-groups.json), as CI runs them.
run_grouped() {
  local tier="$1" config="bunfig.$1.toml" extra=()
  [[ ${tier} == int ]] && extra=(--timeout 120000)
  cp "${sel}/${tier}.list" "${work}/${tier}.list"
  if [[ ! -s ${work}/${tier}.list ]]; then
    note "✅ ${tier}: no test file is reached by this change"
    return 0
  fi
  bun scripts/ci/test-group-owners.ts "${tier}" <"${work}/${tier}.list" >"${work}/${tier}.owners" || return 1
  local orphans
  orphans="$(awk -F'\t' '$2 == "" { print $1 }' "${work}/${tier}.owners")"
  [[ -z ${orphans} ]] || { note "❌ ${tier}: no test group owns: ${orphans//$'\n'/, }" && return 1; }
  local group files file owners ok=0 grouped=0 listed
  listed="$(wc -l <"${work}/${tier}.list" | tr -d ' ')"
  while IFS= read -r group; do
    files=()
    while IFS=$'\t' read -r file owners; do
      [[ ${owners%%,*} == "${group}" ]] && files+=("./${file}")
    done <"${work}/${tier}.owners"
    [[ ${#files[@]} -eq 0 ]] && continue
    grouped=$((grouped + ${#files[@]}))
    run_files "${tier} group ${group}" --config="${config}" "${extra[@]}" -- "${files[@]}" || ok=1
  done < <(jq -r --arg t "${tier}" '.[$t][].name' config/test-groups.json)
  [[ ${grouped} -eq ${listed} ]] || { note "❌ ${tier}: the groups ran ${grouped} of ${listed} listed files" && ok=1; }
  return ${ok}
}

run_tier() {
  case "$1" in
  unit) run_grouped unit ;;
  int) run_grouped int ;;
  sit)
    [[ -s ${sel}/sit.list ]] || { note "✅ sit: no test file is reached by this change" && return 0; }
    mapfile -t sit_files <"${sel}/sit.list"
    SIT_DRIVER=inprocess run_files "sit" --config=bunfig.sit.toml --timeout 120000 -- "${sit_files[@]/#/./}"
    ;;
  scripts)
    [[ -s ${sel}/scripts.list ]] || { note "✅ scripts: no test file is reached by this change" && return 0; }
    mapfile -t script_files <"${sel}/scripts.list"
    run_files "scripts" -- "${script_files[@]/#/./}"
    ;;
  *) echo "❌ unknown tier $1" >&2 && return 2 ;;
  esac
}

IFS=',' read -r -a wanted <<<"${tiers}"
if [[ ${dry_run} -eq 1 ]]; then
  for tier in "${wanted[@]}"; do
    echo "DRY RUN ${tier}: $(wc -l <"${sel}/${tier}.list" | tr -d ' ') files"
    cat "${sel}/${tier}.list"
  done
  exit 0
fi

for tier in "${wanted[@]}"; do
  if run_tier "${tier}"; then status[${tier}]=pass; else status[${tier}]=FAIL && failed=1; fi
done
note "node proof:"
for tier in "${wanted[@]}"; do note "  ${tier}: ${status[${tier}]}"; done
exit "${failed}"
