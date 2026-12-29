#!/usr/bin/env bash
# The 100% coverage ledger gate for one tier, over the LCOV of ONE serial run or of the tier's test
# groups (config/test-groups.json), each of which is a serial run of its own share of the files.
#
#   coverage-ledger.sh <unit|int> <lcov>...
#   coverage-ledger.sh <unit|int> --groups <dir>   # <dir>/<group>/lcov.info, every group
#
# It judges the files inside the tier's scope (`lib/` directories for unit, `adapters/` for int, at any depth
# of a workspace package): the ledger is non-empty, every line is hit, and no source file is missing from it.
#
# GROUPS ARE MERGED PER FILE, NEVER PER LINE. A source file passes when ONE group's ledger shows it
# at 100%. That is exactly what one serial run would conclude, because Bun reports a function it
# never ran coarsely — the whole range, blank and comment lines included — so a group's 100% means
# it ran every function in the file and its line set is the serial one. Adding lines up across
# groups is NOT sound: groups disagree about which lines exist, a union of lines is red for ever, and
# an intersection hid real misses when measured. A file only covered across groups therefore fails
# here, naming the groups, and the remedy is a test for its missed lines in the group that owns it.
#
# A SCOPED RUN (scripts/ci/scope.ts): quick.sh exports FY_CI_SCOPE_FILE for a pull request whose unit tests were narrowed
# to the changed plugins. The unit ledger is then judged for the packages that RAN only - every platform package and the
# selected plugins - and the plugins the scope skipped are left out of both the source list and the judged records
# (their lib files are loaded, but not fully exercised, by the platform tests). A PLATFORM file (outside packages/plugins/) that
# is under 100% and that no test which ran imports is exercised only by those skipped tests, so it is left out too. It says so in its last line, which is
# NEVER the complete-ledger sentence: a scoped ledger must not pass for a complete one. int is never scoped.
#
# A PREFLIGHT RUN (scripts/ci/preflight.ts): FY_LEDGER_ONLY names a file of source paths (one `packages/...` path a line), and ONLY those files are
# judged, by the same rules (100% in one group, present in the ledger). The groups run are a few, so every other file is partial by design
# and is neither judged nor named. It says so in its last line, which is NEVER the complete-ledger sentence.
#
# Only POSIX tools (bash, awk, grep, find, sort, comm), so the CI ledger job runs without a nix shell. The scope file is
# JSON, read with jq like config/test-groups.json above.
set -euo pipefail

mode="${1:-}"
[[ ${mode} != "unit" && ${mode} != "int" ]] && echo "❌ usage: $0 <unit|int> <lcov>... | --groups <dir>" >&2 && exit 2
shift
[[ $# -eq 0 ]] && echo "❌ usage: $0 <unit|int> <lcov>... | --groups <dir>" >&2 && exit 2

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# The CI ledger job: one ledger per group named in config/test-groups.json, and no judgement at all
# while one is missing — a group that never reported would otherwise just be files "missing".
if [[ $1 == "--groups" ]]; then
  [[ $# -ne 2 ]] && echo "❌ usage: $0 <unit|int> --groups <dir>" >&2 && exit 2
  mapfile -t names < <(jq -r --arg mode "${mode}" '.[$mode] // [] | .[].name' config/test-groups.json)
  [[ ${#names[@]} -eq 0 ]] && echo "❌ config/test-groups.json names no ${mode} test groups" >&2 && exit 1
  ledgers=()
  for name in "${names[@]}"; do
    ledger="$2/${name}/lcov.info"
    # Also accept the former download-artifact layout for saved CI evidence/local diagnosis.
    [[ ! -f ${ledger} && -f $2/coverage-${mode}-${name}/lcov.info ]] && ledger="$2/coverage-${mode}-${name}/lcov.info"
    ledgers+=("${ledger}")
  done
  set -- "${ledgers[@]}"
fi

# Every ledger named must exist. A test group's may be empty: its suites loaded no in-scope source.
for lcov in "$@"; do
  [[ ! -f ${lcov} ]] && echo "❌ No coverage artifact found at ${lcov}" >&2 && exit 1
done

scope="lib/"
[[ ${mode} == "int" ]] && scope="adapters/"
skipped_rels=()
if [[ ${mode} == "unit" && -n ${FY_CI_SCOPE_FILE:-} ]]; then
  [[ -f ${FY_CI_SCOPE_FILE} && "$(jq -r '.mode' "${FY_CI_SCOPE_FILE}")" == "scoped" ]] ||
    { echo "❌ FY_CI_SCOPE_FILE (${FY_CI_SCOPE_FILE}) is not a SCOPED decision" >&2 && exit 1; }
  mapfile -t skipped_rels < <(jq -r '.skipped[].rel' "${FY_CI_SCOPE_FILE}")
fi
# One alternation of the skipped plugins' folders (empty when nothing is skipped), for awk's path tests.
skipped_alternation="$(IFS='|' && echo "${skipped_rels[*]:-}")"
# What counts as a source file with something to cover: a declaration at the top level or an indented const/let/var. One pattern for the ledger's
# source list and for the preflight's named files, so a types-only file (interfaces, type aliases) is judged by neither.
source_pattern='^(export )?(async )?(function|class|const|let|var|enum)\b|^[[:space:]]*(const|let|var)\b'
only_file="${FY_LEDGER_ONLY:-}"
only_sorted=""
if [[ -n ${only_file} ]]; then
  [[ -s ${only_file} ]] || { echo "❌ FY_LEDGER_ONLY (${only_file}) is missing or empty" >&2 && exit 1; }
  only_sorted="$(mktemp)"
  sort -u "${only_file}" >"${only_sorted}"
  # A named file with no declaration the ledger counts (types only) is in no ledger, exactly as without FY_LEDGER_ONLY: leave it out, and pass when none is
  # left. The test is the same as the full run's two ways in: it matches the source pattern, OR some report holds a record for it with executable lines (the
  # full run judges every such record whatever the pattern says). A named path that does not exist is an error, never "types only".
  executable="$(mktemp)"
  awk '
    /^SF:/ { path = substr($0, 4); gsub(/\\\\/, "/", path); sub(/^.*\/packages\//, "packages/", path) }
    /^LF:/ { if (substr($0, 4) + 0 > 0) print path }
  ' "$@" | sort -u >"${executable}"
  declared="$(mktemp)"
  absent=""
  while IFS= read -r named; do
    if [[ ! -f ${named} ]]; then
      absent="${named}"
      break
    fi
    if grep -qE "${source_pattern}" "${named}" || grep -qxF "${named}" "${executable}"; then echo "${named}"; fi
  done <"${only_sorted}" >"${declared}"
  rm -f "${executable}"
  if [[ -n ${absent} ]]; then
    echo "❌ FY_LEDGER_ONLY names ${absent}, which does not exist here" >&2
    rm -f "${declared}" "${only_sorted}"
    exit 1
  fi
  if [[ ! -s ${declared} ]]; then
    echo "✅ PREFLIGHT ledger: none of the $(wc -l <"${only_sorted}" | tr -d ' ') named file(s) declares anything the ${mode} ledger counts (types only); nothing to judge. This is NOT the complete ${mode} production ledger."
    rm -f "${declared}" "${only_sorted}"
    exit 0
  fi
  mv "${declared}" "${only_sorted}"
fi
# A SCOPED run judges a PLATFORM file (not under packages/plugins/) only when a test that ran names it: its own tests are
# then in the run. A platform file nothing that ran imports is exercised only by the skipped plugins' tests, so under 100%
# it is left out of the ledger (and out of its source list) here; a FULL run has no such exemption.
owned="$(mktemp)"
exempt_list="$(mktemp)"
trap 'rm -f "${only_sorted:-}" "${source_list:-}" "${coverage_list:-}" "${judged:-}" "${owned}" "${exempt_list}"' EXIT
if [[ ${#skipped_rels[@]} -gt 0 ]]; then
  {
    jq -r '.alwaysRun[].file' "${FY_CI_SCOPE_FILE}"
    find packages -path '*/node_modules' -prune -o -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) -print |
      awk -v skips="${skipped_alternation}" '$0 !~ ("^(" skips ")/")'
  } |
    xargs grep -ohE "['\"][^'\"]*/[^'\"/]+['\"]" 2>/dev/null |
    sed -E "s/^.*\/([^\/'\"]+)['\"]$/\1/; s/\.(m|c)?[jt]sx?$//" | sort -u >"${owned}" || true
fi
exempt_awk='
  BEGIN { if (scoped) while ((getline name < owned_file) > 0) owned[name] = 1 }
  function exempt(sf,   name) {
    if (!scoped || sf ~ /(^|\/)packages\/plugins\//) return 0
    name = sf; sub(/^.*\//, "", name); sub(/\.[^.]*$/, "", name)
    return !(name in owned)
  }'
scoped=0
[[ ${#skipped_rels[@]} -gt 0 ]] && scoped=1
coverage_file="coverage/${mode}/lcov.info"
if [[ $# -gt 1 || $1 != "${coverage_file}" ]]; then
  mkdir -p "coverage/${mode}"
  merged="$(mktemp)"
  ledger_scope="lib/"
  [[ ${mode} == "int" ]] && ledger_scope="adapters/"
  awk -v scope="${ledger_scope}" -v scoped="${scoped}" -v owned_file="${owned}" -v skips="${skipped_alternation}" -v only_file="${only_sorted}" "${exempt_awk}"'
    BEGIN { if (only_file != "") while ((getline name < only_file) > 0) only[name] = 1 }
    function wanted(sf,   rel) {
      if (only_file == "") return 1
      rel = sf; gsub(/\\\\/, "/", rel); sub(/^.*\/packages\//, "packages/", rel)
      return rel in only
    }
    FNR == 1 { group = FILENAME; sub(/\/lcov\.info$/, "", group); sub(/^.*\//, "", group); sub(/^coverage-(unit|int)-/, "", group) }
    /^SF:/ { sf = substr($0, 4); record = $0 "\n"; lf = 0; lh = 0; next }
    /^end_of_record/ {
      record = record $0 "\n"
      if (!(sf in order)) { order[sf] = ++files; paths[files] = sf }
      seen[sf] = seen[sf] sprintf(" %s %d/%d", group, lh, lf)
      if (lf > 0 && lh == lf && !(sf in whole)) whole[sf] = record
      if (lf > most_lf[sf]) most_lf[sf] = lf
      if (!(sf in best) || lh > best_lh[sf]) { best[sf] = record; best_lh[sf] = lh }
      next
    }
    /^LF:/ { lf = substr($0, 4) + 0 }
    /^LH:/ { lh = substr($0, 4) + 0 }
    { record = record $0 "\n" }
    END {
      for (i = 1; i <= files; i++) {
        sf = paths[i]
        if (sf in whole) { printf "%s", whole[sf]; continue }
        # Nothing executable in ANY group (a types-only module): the serial ledger records it as 0/0
        # too. A 0/0 from one group never excuses unhit lines in another.
        if (most_lf[sf] == 0) { printf "%s", best[sf]; continue }
        # Only a file the tier judges (below) is reported; any other is carried for the record.
        # A SCOPED run does not judge a skipped plugin file, nor a platform file only skipped plugin tests exercise.
        if (wanted(sf) && sf ~ ("(^|/)packages/.*/" scope) && !exempt(sf) && !(skips != "" && sf ~ ("(^|/)(" skips ")/"))) printf "❌ %s reaches 100%% in no single test group (lines hit/found:%s); test its missed lines in the group that owns it\n", sf, seen[sf] > "/dev/stderr"
        printf "%s", best[sf]
      }
    }
  ' "$@" >"${merged}"
  mv "${merged}" "${coverage_file}"
fi

# THE TIERS' SCOPE (Ferretry 5.0 layout, docs/rebuild/spine.md §3): every directory named `lib/` (pure,
# the unit ledger) or `adapters/` (IO, the integration ledger) inside a workspace package, at any depth —
# `packages/plugins/<id>/daemon/lib/`, `packages/core/kernel/host/lib/` and so on. A new package or half is
# in the ledger the moment it has such a directory; nobody lists it here. Files outside those directories
# (contracts, manifests, host entries, skeleton halves) are not judged by either ledger.
mapfile -t scope_dirs < <(find packages -path '*/node_modules' -prune -o -path '*/tests' -prune -o -type d -name "${scope%/}" -print | sort |
  awk -v skips="${skipped_alternation}" 'skips == "" || $0 !~ ("^(" skips ")/")')
source_list="$(mktemp)"
coverage_list="$(mktemp)"
judged="$(mktemp)"

# Only the records inside the tier's scope are judged.
awk -v scope="${scope}" -v skips="${skipped_alternation}" -v scoped="${scoped}" -v owned_file="${owned}" -v exempt_out="${exempt_list}" -v only_file="${only_sorted}" "${exempt_awk}"'
  BEGIN { if (only_file != "") while ((getline name < only_file) > 0) only[name] = 1 }
  /^SF:/ {
    path = substr($0, 4); gsub(/\\\\/, "/", path)
    keep = (path ~ "(^|/)packages/.*/" scope)
    if (keep && only_file != "") { rel = path; sub(/^.*\/packages\//, "packages/", rel); keep = (rel in only) }
    if (keep && skips != "" && path ~ ("(^|/)(" skips ")/")) keep = 0
    buf = ""; lf = 0; lh = 0
  }
  /^LF:/ { lf = substr($0, 4) + 0 }
  /^LH:/ { lh = substr($0, 4) + 0 }
  keep { buf = buf $0 "\n" }
  /^end_of_record/ {
    if (keep) {
      if (lh < lf && exempt(path)) { sub(/^.*\/packages\//, "packages/", path); print path > exempt_out }
      else printf "%s", buf
    }
    keep = 0
  }
' "${coverage_file}" >"${judged}"

if [[ ${#scope_dirs[@]} -eq 0 ]]; then
  if [[ -s ${judged} ]]; then
    echo "❌ the ${mode} ledger covers ${scope} files, but no ${scope} directory was found under packages/" >&2
    exit 1
  fi
  echo "✅ No ${scope} directory exists in any workspace package yet: the ${mode} ledger has nothing to judge (${coverage_file})" |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi

awk '
  BEGIN { files = 0; lines_found = 0; lines_hit = 0 }
  /^SF:/ { files++ }
  /^LF:/ { lines_found += substr($0, 4) + 0 }
  /^LH:/ { lines_hit += substr($0, 4) + 0 }
  END {
    if (files == 0) {
      print "❌ coverage ledger contains no source files" > "/dev/stderr"
      exit 1
    }
    if (lines_found == 0) {
      print "❌ coverage ledger contains no executable lines" > "/dev/stderr"
      exit 1
    }
    if (lines_hit != lines_found) {
      printf "❌ coverage is not 100%%: %d/%d lines hit\n", lines_hit, lines_found > "/dev/stderr"
      exit 1
    }
  }
' "${judged}"

# GNU grep rather than rg, for the POSIX-only promise above; on these directories the two list the
# same files.
grep -rlE --include='*.ts' --include='*.tsx' --include='*.mts' --include='*.cts' \
  "${source_pattern}" "${scope_dirs[@]}" |
  sort -u >"${source_list}"
[[ -n ${only_sorted} ]] && { comm -12 "${source_list}" "${only_sorted}" >"${source_list}.only" && mv "${source_list}.only" "${source_list}"; }
awk '
  /^SF:/ {
    path = substr($0, 4)
    gsub(/\\\\/, "/", path)
    if (path ~ /\/packages\//) sub(/^.*\/packages\//, "packages/", path)
    print path
  }
' "${judged}" | sort -u >"${coverage_list}"
# EVERY missing file is named, not the first: a full run is 45 minutes, so one file per run turns three new files into
# three runs.
missing="$(comm -23 "${source_list}" "${coverage_list}" | comm -23 - <(sort -u "${exempt_list}"))"
if [[ -n ${missing} ]]; then
  while IFS= read -r each; do echo "❌ source file missing from coverage ledger: ${each}" >&2; done <<<"${missing}"
  exit 1
fi

if [[ -n ${only_sorted} ]]; then
  echo "✅ PREFLIGHT ledger: $(wc -l <"${only_sorted}" | tr -d ' ') named file(s) reach 100% in one group (the groups run only). This is NOT the complete ${mode} production ledger."
  exit 0
fi
if [[ ${#skipped_rels[@]} -gt 0 ]]; then
  exempted="$(sort -u "${exempt_list}" | wc -l | tr -d ' ')"
  # Deliberately a different sentence from the full run's below, in the log and the step summary.
  echo "⚠️ SCOPED coverage ledger: 100% for the platform packages and the selected plugins; ${#skipped_rels[@]} unselected plugins were not run and are NOT judged, nor are ${exempted} platform files only those plugins' tests exercise. This is NOT the complete ${mode} production ledger: ${coverage_file}" |
    tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  exit 0
fi
echo "✅ Coverage artifact matches the complete ${mode} production ledger: ${coverage_file}"
