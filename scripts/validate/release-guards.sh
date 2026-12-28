#!/usr/bin/env bash
set -euo pipefail

# What the workflow files of THIS tree promise about releases, and what they cannot. Read the table, not the title.
#
# WHY. `rebuild/5.0` is a long-lived branch whose workflows run on every push to it, and a TAG is not a branch:
# `v*.*.*` fires for a tag on any commit. The release path is a chain of triggers (CI -> Release -> tag -> CD), and
# one unguarded link is enough, so this reads every workflow's triggers and holds each link to the ref.
#
# THE PROOF, HONESTLY (what governs, and where it stops)
#   workflow      trigger                    what keeps it off 5.0
#   release.yaml  workflow_run of CI on main  main's copy of the file governs (a workflow_run workflow runs the DEFAULT
#                                             branch's file), so this tree's copy decides nothing; the check below
#                                             keeps the copy honest for readers. A tag it pushes is on main.
#   cd.yaml       push of a v*.*.* tag        its `main-only` job refuses a tag not on main, but a tag run uses the file
#                                             AT THE TAGGED COMMIT: it covers commits made AFTER this merge only. A tag on
#                                             an older 5.0 commit (or a branch cut from one) runs the old, unguarded file.
#   everything else                          no tag trigger; every job that can write, use an environment or read a
#                                             secret is gated on main (the preview's own workflow on rebuild/preview).
#   ONE EXCEPTION: a `vX.Y.Z-rc.N` tag on rebuild/5.0-after (a GitHub pre-release; docs/standards/semantic-release, "Pre-releases").
#   WHAT STOPS A TAG FROM PUBLISHING is cd.yaml's main-only job: the tagged commit must be on main, and EVERY other job
#   of cd.yaml (compile, the macOS smoke, GoReleaser publish, the Casks commit inside it, the signature) depends on it,
#   directly or through another job. This script proves that dependency below. Declared gap: a v* tag on a 5.0 commit
#   made before this guard would still publish (a tag runs the workflow file AT THE TAGGED COMMIT, so an older commit
#   runs the file it carries); no agent ever creates or pushes a tag (team rule).
#
# WHAT IS CHECKED (per workflow, with yq and jq; `--root <dir>` checks another checkout).
#   1. Release (semantic-release): its only trigger is a `workflow_run` of CI on `main`, and its job repeats the
#      branch in its `if` (documentation of main's behaviour, not a guard on its own). `.releaserc.yaml` releases `main`
#      alone.
#   2. CD (GoReleaser, the cask, the daemon signature): the only workflow triggered by a tag. Its `main-only` job
#      proves the tag is on main and `compile` needs it. GoReleaser publishes only after a green compile
#      (scripts/validate/macos-policy.sh holds that `if`), so a tag off main reaches no publish, cask or signature
#      WHEN CD ITSELF CARRIES THE GUARD, which is true only of commits after this change.
#   3. Any other workflow with a job that can write (`contents: write`), use an environment or read a secret has every
#      such job gated on `github.ref == 'refs/heads/main'`, and no `push.tags` trigger.
#   4. The preview workflow (`pwa-pages-v5.yaml`) is triggered by pushes to `rebuild/preview` and
#      no other branch, every job's `if` OPENS with exactly that one-ref guard (only `&&` may follow it, never a
#      top-level `||`), its signing and deploy jobs use environments of their own, and its deploy job refuses a stale
#      commit (the run branch's head must equal GITHUB_SHA) in a step before `wrangler pages deploy`.
#   4b. The try app workflow (`pwa-pages-try.yaml`, one app per pull request) is dispatched from `rebuild/5.0-after`: every job opens
#      with that ref and a `workflow_dispatch` event, ONLY its `build` job checks out PR code (and holds no secret and no
#      environment), `sign` names the RESOLVED merge commit, the never-backwards decision is per branch (a higher run number,
#      no ancestry rule), and a stale PR or a branch that moved refuses the upload.
#   4c. The model feed (`model-feed.yaml`) runs from `rebuild/5.0-after` and keeps its own hourly clock (a schedule fires only
#      from the default branch): triggered only by a push to that branch and `workflow_dispatch`, every job opens with that
#      ref, exactly the jobs start, poll, sign, deploy and clock, each environment used by exactly its one job (the deploy job
#      in `pwa-deploy-try`, with only CLOUDFLARE_PAGES_TRY_* secrets and no checkout), and only the clock may write
#      (`actions: write`, to dispatch the next run).
#   4d. The model feed's one-time key job (`model-feed-key.yaml`) is dispatched from `rebuild/5.0-after` only: every job opens
#      with that ref and a `workflow_dispatch` event. `seal` makes the key and has no checkout, no environment and no secret,
#      writes nothing but its own attestation, uses only SHA-pinned upload-artifact and attest-build-provenance, and takes
#      GitHub's secrets public key from two workflow-level values, never an input. `verify` uses `model-feed`, reads only
#      MODEL_FEED_SIGNING_KEY, has no checkout, and its step with the key holds no write token.
#   5. The Cloudflare token never meets checkout code: a deploy job (the PWA workflows AND the hosted relay and
#      link-store workflows) that reads a CLOUDFLARE secret (spelled any way: any case, `secrets[...]`, `toJSON(secrets)`,
#      `secrets: inherit`) has no checkout, no action but the SHA-pinned download/upload-artifact, no reusable workflow, no
#      nix, bun, bunx, npx, npm exec, npm x or clone, and runs wrangler only from an exact-version, secret-free npm install,
#      with the commit passed to `wrangler pages deploy` (a Worker `wrangler deploy` passes `--no-bundle`). In the two Worker
#      workflows a job that has checkout code (their `build`) reads no secret at all, and the token job does not trust
#      what `build` hands it: before any step with a secret it checks the hand-off directory (`ls -A` is exactly the
#      expected files), the configuration's keys (a subset of an allow-list with no `build`, `data_blobs`, `wasm_modules`
#      or `text_blobs`), `.main == "worker.js"` and the pinned Worker `.name`; it also runs no `bash`, `sh`, `source` or
#      `node` on a file, and a wrangler `deploy` by path or through `node` needs `--no-bundle` like a bare one.
#   4e. The rolling preview (docs/standards/ci-cd, "Rolling preview"): `rolling-preview.yaml`, called by `int-after.yaml`'s `preview` job, BUILDS
#      the files and can write nothing: no job of either file may write, use an environment or read a secret; it has no push, tag or schedule
#      trigger; `preview` opens on the one ref `rebuild/5.0-after` and needs a green executed run (`int`, `verdict` AND `guard` all success), or a
#      sealed train proof (`gate` said `proved` and `int` was skipped, with `verdict` and `guard` success). The files become public in
#      ONE place, `pwa-pages-v5.yaml`'s `publish-build`, the only job of these files that can write: exactly `contents: write`,
#      no environment, no secret, no status function in its `if`, after `deploy` succeeded, its whole execution surface pinned like a token
#      job's (token-jobs.sh); and `deploy` waits for `public-build` (read only), so an app without a whole build is not deployed.
#      `scripts/release/preview.sh` names only the tag `v5-preview`, marks the release a pre-release and never latest, and never
#      pushes, creates or moves a ref or tag itself (the release creates it once, on the default branch: no `git/refs` call).
#      `v5-preview` does not match cd.yaml's `v*.*.*`.
#   6. Nothing but CD and the Release workflow's own steps names `Casks/` or semantic-release.

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root_dir="$(git rev-parse --show-toplevel)"
if [[ ${1:-} == --root ]]; then root_dir="$(cd "${2:?--root needs a directory}" && pwd)"; fi
cd "${root_dir}"

status=0
fail() {
  echo "❌ $*" >&2
  status=1
}

workflows=(.github/workflows/*.yaml)
# Each file is parsed once per run: yq costs ~35 ms a call and the rules below ask for the same file ~140 times. The parsing runs
# side by side up front; the rules then read the JSON out of this shell's own memory (printf is a builtin, so a read forks nothing,
# and a pipeline's subshell still sees it).
declare -A json_text=()
declare -A json_failed=()
json_cache="$(mktemp -d)"
trap 'rm -rf "${json_cache}"' EXIT
for source in "${workflows[@]}" .releaserc.yaml .goreleaser.yaml; do
  [[ -f ${source} ]] || continue
  (yq -o=json '.' "${source}" >"${json_cache}/${source//\//_}" 2>/dev/null || rm -f "${json_cache}/${source//\//_}") &
done
wait
for source in "${workflows[@]}" .releaserc.yaml .goreleaser.yaml; do
  [[ -f ${source} ]] || continue
  if [[ -f ${json_cache}/${source//\//_} ]]; then json_text[${source}]="$(<"${json_cache}/${source//\//_}")"; else json_failed[${source}]=1; fi
done
json() {
  [[ -z ${json_failed[$1]:-} ]] || return 1
  if [[ -n ${json_text[$1]+set} ]]; then printf '%s\n' "${json_text[$1]}"; else yq -o=json '.' "$1"; fi
}

# `on` as JSON; YAML 1.1 reads a bare `on` key as the boolean true, which yq keeps as "on".
triggers() { json "$1" | jq -c '.on // .["true"] // {}'; }

release=.github/workflows/release.yaml
cd_workflow=.github/workflows/cd.yaml
preview=.github/workflows/pwa-pages-v5.yaml
main_ref="github.ref == 'refs/heads/main'"
# THE TWO WAYS IN of the hosted app, and no third: a push to rebuild/preview, or a stable tag (a 'v' name with no '-', so never a release candidate).
# Every job opens its `if` with exactly this text; the tag's major, its place on main and its public release are decided inside (pwa-app-gate.sh).
preview_ref_guard="(github.ref == 'refs/heads/rebuild/preview' || (github.ref_type == 'tag' && startsWith(github.ref_name, 'v') && !contains(github.ref_name, '-')))"
try_app=.github/workflows/pwa-pages-try.yaml
try_ref_guard="github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name == 'workflow_dispatch'"
feed_workflow=.github/workflows/model-feed.yaml
feed_ref_guard="github.ref == 'refs/heads/rebuild/5.0-after'"
feed_key_workflow=.github/workflows/model-feed-key.yaml
feed_key_ref_guard="github.ref == 'refs/heads/rebuild/5.0-after' && github.event_name == 'workflow_dispatch'"

# 1. Release
if [[ -f ${release} ]]; then
  [[ "$(triggers "${release}" | jq -c 'keys')" == '["workflow_run"]' ]] ||
    fail "${release} must be triggered by workflow_run alone"
  triggers "${release}" | jq -e '.workflow_run.workflows == ["CI"] and .workflow_run.branches == ["main"]' >/dev/null ||
    fail "${release} must run only after CI on main (workflow_run.workflows [CI], branches [main])"
  json "${release}" | jq -e '[.jobs[] | .if // ""] | all(contains("workflow_run.head_branch == '"'"'main'"'"'"))' >/dev/null ||
    fail "every job of ${release} must repeat head_branch == 'main' in its if"
fi
if [[ -f .releaserc.yaml ]]; then
  [[ "$(json .releaserc.yaml | jq -c '.branches')" == '["main"]' ]] ||
    fail ".releaserc.yaml must release main alone"
fi

# 2. CD
if [[ -f ${cd_workflow} ]]; then
  json "${cd_workflow}" | jq -e '.jobs["main-only"] != null' >/dev/null || fail "${cd_workflow} needs a main-only job"
  json "${cd_workflow}" | jq -e '.jobs["main-only"].steps | map(.run // "") | join("\n") | contains("merge-base --is-ancestor") and contains("origin/main")' >/dev/null ||
    fail "${cd_workflow}: main-only must prove the tagged commit is an ancestor of origin/main"
  json "${cd_workflow}" | jq -e '.jobs.compile.needs | (if type == "array" then . else [.] end) | index("main-only") != null' >/dev/null ||
    fail "${cd_workflow}: job compile must need main-only"
  json "${cd_workflow}" | jq -e '.jobs.goreleaser.if | contains("needs.compile.result == '"'"'success'"'"'")' >/dev/null ||
    fail "${cd_workflow}: goreleaser's if must require a successful compile, which main-only gates"
  json "${cd_workflow}" | jq -e '.jobs.goreleaser.needs | index("compile") != null' >/dev/null ||
    fail "${cd_workflow}: goreleaser must need compile"
  # With the owner's MACOS_SMOKE=skip switch compile is SKIPPED, and a refused tag skips it too: only main-only's own
  # result tells the two apart, so goreleaser must need it and require its success.
  json "${cd_workflow}" | jq -e '.jobs.goreleaser.needs | index("main-only") != null' >/dev/null ||
    fail "${cd_workflow}: goreleaser must need main-only (a skipped compile does not prove the tag is on main)"
  json "${cd_workflow}" | jq -e '.jobs.goreleaser.if | contains("needs.main-only.result == '"'"'success'"'"'")' >/dev/null ||
    fail "${cd_workflow}: goreleaser's if must require main-only to have succeeded"
  # EVERY job other than main-only must depend on it, directly or through other jobs (a new publishing job cannot skip it).
  unguarded="$(json "${cd_workflow}" | jq -r '
    .jobs as $jobs
    | def needs($j): ($jobs[$j].needs // []) | if type == "array" then . else [.] end;
      def reach($j): needs($j) as $direct | $direct + ($direct | map(reach(.)) | add // []);
    $jobs | keys[] | select(. != "main-only") | select([reach(.)[] | select(. == "main-only")] | length == 0)')"
  [[ -z ${unguarded} ]] || fail "${cd_workflow}: job(s) not behind main-only, so a tag off main could run them: ${unguarded//$'\n'/, }"

  # The one other thing main-only admits: a vX.Y.Z-rc.N PRE-RELEASE tagged on rebuild/5.0-after. Every v4 updater reads
  # GitHub's `releases/latest` (which skips a pre-release) or a tag with no '-' in it, so what keeps a v4 machine from being
  # offered it is that it is published as a pre-release, reaches no cask, no apt/yum channel and no nix pin, and that nothing
  # else with a '-' in its tag gets through. Each of those is proved here.
  json "${cd_workflow}" | jq -e '.jobs["main-only"].steps | map(.run // "") | join("\n")
    | contains("origin/rebuild/5.0-after") and contains("-rc\\.[0-9]+$") and contains("== *-*")' >/dev/null ||
    fail "${cd_workflow}: main-only must admit a tag with a '-' only as vX.Y.Z-rc.N on origin/rebuild/5.0-after"
  json "${cd_workflow}" | jq -e '.jobs.fury.if | contains("!contains(github.ref_name, '"'"'-'"'"')")' >/dev/null ||
    fail "${cd_workflow}: the fury (apt/yum) job must skip a pre-release, which apt upgrade would offer a v4 machine"
  # Code from an unprotected branch must never reach DAEMON_RELEASE_SIGNING_KEY: the signing job skips a '-' tag.
  json "${cd_workflow}" | jq -e '.jobs.sign.if | contains("!contains(github.ref_name, '"'"'-'"'"')")' >/dev/null ||
    fail "${cd_workflow}: the sign job must skip a pre-release, whose code comes from an unprotected branch and must never reach the signing key"
  json "${cd_workflow}" | jq -e '[.jobs.compile.if, .jobs["smoke-darwin"].if, .jobs.goreleaser.if] | all(contains("contains(github.ref_name, '"'"'-'"'"')"))' >/dev/null ||
    fail "${cd_workflow}: a pre-release must always run the darwin smoke (compile, smoke-darwin and goreleaser must read the tag, so MACOS_SMOKE=skip never skips an rc)"
  # A pre-release is built for the 5.0 preview's app (its origin and key come from scripts/ci/hosted-app-origin.sh reading the tag; it is
  # never a test build), so BOTH steps that compile what ships (the `compile` job feeding the darwin smoke, and the publish step GoReleaser archives from)
  # must hand it the tag. Without it an rc would link to the production v4 app, which refuses a 5.0 daemon.
  json "${cd_workflow}" | jq -e '[(.jobs.compile.steps[] | select((.run // "") | contains("compile.sh"))),
      (.jobs.goreleaser.steps[] | select((.run // "") | contains("publish.sh")))]
    | length == 2 and all(.[]; .env.FY_RELEASE_TAG == "${{ github.ref_name }}")' >/dev/null ||
    fail "${cd_workflow}: the compile step and the publish step must both set FY_RELEASE_TAG to \${{ github.ref_name }}, or a pre-release is built for the production app"
  json "${cd_workflow}" | jq -e '[.jobs.goreleaser.steps[] | select((.if // "") | contains("contains(github.ref_name, '"'"'-'"'"')")) | .run // ""]
    | any(contains("isPrerelease"))' >/dev/null ||
    fail "${cd_workflow}: the goreleaser job must prove a '-' tag was published as a GitHub pre-release (gh release view --json isPrerelease)"
  if [[ -f .goreleaser.yaml ]]; then
    json .goreleaser.yaml | jq -e '.release.prerelease == "auto"' >/dev/null ||
      fail '.goreleaser.yaml: release.prerelease must be auto, so a vX.Y.Z-rc.N tag is a GitHub pre-release and never "latest"'
    json .goreleaser.yaml | jq -e '[.homebrew_casks[] | select(.name == "ferretry")] | length == 1 and all(.[]; .skip_upload == "{{ if eq .Env.FY_RELEASE_HELD \"false\" }}auto{{ else }}true{{ end }}")' >/dev/null ||
      fail ".goreleaser.yaml: the ferretry cask must keep skip_upload auto (a pre-release commits nothing to Casks/) and also skip a held release (FY_RELEASE_HELD, scripts/release/is-held.sh)"
  fi
fi

rolling=.github/workflows/rolling-preview.yaml
int_after=.github/workflows/int-after.yaml
rolling_ref_guard="github.ref == 'refs/heads/rebuild/5.0-after'"

# 3. Everything else that can write, use an environment or read a secret
for workflow in "${workflows[@]}"; do
  [[ ${workflow} == "${release}" || ${workflow} == "${cd_workflow}" || ${workflow} == "${preview}" || ${workflow} == "${try_app}" || ${workflow} == "${feed_workflow}" || ${workflow} == "${feed_key_workflow}" || ${workflow} == "${rolling}" ]] && continue
  if triggers "${workflow}" | jq -e '(.push // {}) | has("tags")' >/dev/null; then
    fail "${workflow} is triggered by a tag; only CD may be"
  fi
  while IFS=$'\t' read -r job guarded; do
    [[ ${guarded} == yes ]] || fail "${workflow}: job ${job} can write, use an environment or read a secret, so its if must require ${main_ref}"
  done < <(json "${workflow}" | jq -r --arg ref "${main_ref}" '
    .jobs // {} | to_entries[]
    | select((.value | tostring | test("contents\": *\"write|secrets\\.|\"environment\"")))
    | "\(.key)\t\(if ((.value.if // "") | tostring | contains($ref)) then "yes" else "no" end)"')
done

# 3b. A MERGE INTO MAIN DEPLOYS NOTHING. The version 4 hosted app and the hosted Worker are shared with 5.0, so what a push to main
#     starts must hold no Cloudflare secret, no environment and no wrangler. GitHub's branch-pattern language is not parsed here: a
#     workflow may be started by a push only if it is ci.yaml, or the push is tags only, or `branches` is a list of exact names (never
#     `main`); a workflow_run workflow is release.yaml or refused. ci.yaml, release.yaml and the local workflows they call hold nothing above.
ls .github/workflows/*.yml >/dev/null 2>&1 && fail ".github/workflows holds a *.yml file; every rule here reads *.yaml only (rename it)"
for workflow in "${workflows[@]}"; do
  triggers "${workflow}" | jq -e --arg ci ".github/workflows/ci.yaml" --arg release "${release}" --arg me "${workflow}" '
    (if type == "string" then {(.): null} elif type == "array" then (map({(.): null}) | add // {}) else . end) as $t
    | (($t | has("push") | not) or $me == $ci
       or ($t.push | type == "object" and (has("branches") | not) and (has("branches-ignore") | not) and has("tags"))
       or ($t.push | type == "object" and (has("branches-ignore") | not) and (.branches | type == "array") and (.branches | all(type == "string" and test("^[A-Za-z0-9._/-]+$") and . != "main"))))
      and (($t | has("workflow_run") | not) or $me == $release)' >/dev/null ||
    fail "${workflow}: a push or workflow_run may start only ci.yaml, release.yaml, a tags-only push, or a push on a list of exact branch names other than main (no pattern, no branches-ignore, no filter at all)"
done
declare -A reached=()
reach() { # a workflow and every local workflow it calls
  [[ -z ${reached[$1]:-} && -f $1 ]] || return 0
  reached[$1]=1
  local next
  while IFS= read -r next; do reach "${next#./}"; done < <(json "$1" | jq -r '.jobs[]? | .uses // empty | select(startswith("./.github/workflows/"))')
}
reach .github/workflows/ci.yaml
reach "${release}"
for workflow in "${!reached[@]}"; do
  json "${workflow}" | jq -e '[.. | strings | select(test("secrets\\.cloudflare|secrets\\[|tojson\\(\\s*secrets|^inherit$|wrangler"; "i"))] == [] and ([.. | objects | has("environment")] | any | not)' >/dev/null ||
    fail "${workflow}: what a push to main starts (this file, or one it calls) reads a Cloudflare secret, uses an environment or runs wrangler"
done
# Every Pages deploy names its project, as a literal from this list (never a variable), and so does every --project-name. A run step is
# read whole, its backslash-newline continuations joined: a step that holds `pages deploy` anywhere must hold a listed --project-name.
# The version 4 project name `ferretry` is refused in every other place a project is named (project create/delete, an API path).
pages_projects='ferretry-v5|ferretry-try|ferretry-feed'
for workflow in "${workflows[@]}"; do
  json "${workflow}" | jq -e --arg names "${pages_projects}" '
    [.jobs[]?.steps[]? | (.run // "") | gsub("\\\\\n"; " ")] as $steps
    | ("--project-name(=|\\s+)[\"\u0027]?(" + $names + ")[\"\u0027]?(\\s|$)") as $named
    | ([$steps[] | select(test("pages\\s+deploy"))] | all(test($named)))
      and ([$steps[] | scan("--project-name(?:=|\\s+)(\\S+)") | .[0] | gsub("[\"\u0027]"; "") | select(test("^(" + $names + ")$") | not)] == [])
      and ([.. | strings | select(test("pages\\s+project\\s+(create|delete)\\s+[\"\u0027]?ferretry(?![\\w.-])|pages/projects/ferretry(?![\\w.-])|project_name\\s*==\\s*\"ferretry\"|projectName:\\s*[\"\u0027]?ferretry(?![\\w.-])"))] == [])' >/dev/null ||
    fail "${workflow}: every step with \`pages deploy\` and every --project-name must name a literal Pages project from (${pages_projects//|/, }); never a variable, never \`ferretry\` itself (the version 4 app), in a deploy, a project create or an API path"
done

# 4e. The rolling preview
if [[ -f ${rolling} ]]; then
  can_write='test("contents\": *\"write|secrets\\.|\"environment\"")'
  triggers "${rolling}" | jq -e 'keys | all(. == "workflow_call" or . == "workflow_dispatch" or . == "pull_request")' >/dev/null ||
    fail "${rolling} may be triggered only by workflow_call, workflow_dispatch and pull_request (no push, tag or schedule)"
  json "${rolling}" | jq -e '[.jobs[] | select(tostring | '"${can_write}"')] | length == 0' >/dev/null ||
    fail "${rolling}: no job may write, use an environment or read a secret (it builds; pwa-pages-v5.yaml publishes)"
  json "${rolling}" | jq -e '[.. | strings | select(test("Casks/|semantic-release"))] | length == 0' >/dev/null ||
    fail "${rolling} names Casks/ or semantic-release"
  # Like .goreleaser.yaml above, the script is read where it exists: a tree of workflows alone (the other guard tests') checks the
  # workflow rules and not the script's.
  if [[ -f scripts/release/preview.sh ]]; then
    rg -qx "PREVIEW_TAG='v5-preview'" scripts/release/preview.sh || fail "scripts/release/preview.sh must name only the tag v5-preview"
    ! { rg -v '^[[:space:]]*#' scripts/release/preview.sh | rg -q 'git/refs'; } || fail "scripts/release/preview.sh must not create or move a ref: the release creates the tag once, on the default branch"
    rg -q -- '--prerelease --latest=false' scripts/release/preview.sh || fail "scripts/release/preview.sh must create and keep the release a pre-release that is not latest"
    ! { rg -v '^[[:space:]]*#' scripts/release/preview.sh | rg -q 'git push|git tag|Casks/|fury|semantic-release'; } || fail "scripts/release/preview.sh must not push or create a tag, or touch Casks/, Gemfury or semantic-release"
  fi
  # shellcheck disable=SC2053,SC2193
  [[ v5-preview != v*.*.* ]] || fail "v5-preview matches cd.yaml's v*.*.* tag filter"
  if [[ -f ${int_after} ]]; then
    json "${int_after}" | jq -e '[.jobs | to_entries[] | select(.value | tostring | '"${can_write}"') | .key] == []' >/dev/null ||
      fail "${int_after}: no job may write, use an environment or read a secret"
    json "${int_after}" | jq -e --arg ref "${rolling_ref_guard}" '
      .jobs.preview as $p
      | ($p.uses == "./.github/workflows/rolling-preview.yaml")
        and ($p.if | tostring | contains($ref) and contains("needs.int.result == '"'"'success'"'"'") and contains("needs.verdict.result == '"'"'success'"'"'"))
        and ($p.if | tostring | contains("needs.guard.result == '"'"'success'"'"'"))
        and ($p.if | tostring | contains("needs.gate.result == '"'"'success'"'"'"))
        and ($p.if | tostring | contains("needs.gate.outputs.proved == '"'"'true'"'"' && needs.int.result == '"'"'skipped'"'"'") and contains("needs.gate.outputs.run == '"'"'true'"'"' && needs.int.result == '"'"'success'"'"'"))
        and ($p.needs | index("int") != null and index("verdict") != null and index("guard") != null)' >/dev/null ||
      fail "${int_after}: the preview job must call rolling-preview.yaml only on ${rolling_ref_guard} after int, verdict AND guard succeeded"
  else
    fail "${rolling} is called by ${int_after}, which is missing"
  fi
fi

# 4. The preview workflow
if [[ -f ${preview} ]]; then
  triggers "${preview}" | jq -e '.push.branches == ["rebuild/preview"] and .push.tags == ["v*.*.*"] and ((.push | has("paths")) | not)' >/dev/null ||
    fail "${preview} must be triggered by pushes to rebuild/preview and to v*.*.* tags alone (its two ways in)"
  triggers "${preview}" | jq -e 'keys == ["push"]' >/dev/null ||
    fail "${preview} may be triggered only by a push (no workflow_dispatch: a dispatch would skip the never-backwards comparison)"
  # The guard must OPEN the `if`, and only `&&` may follow it: a correctly parenthesised guard followed by a top-level
  # `|| <anything>` would let another condition (another ref, an event) ride along outside it. `||` inside parentheses
  # or a quoted string is fine; one at parenthesis depth 0 after the guard is refused.
  json "${preview}" | jq -e --arg g "${preview_ref_guard}" '
    def top_level_or($s):
      ($s | gsub("'"'"'[^'"'"']*'"'"'"; "'"''"'")) as $t
      | (reduce ($t | explode[]) as $c ({d: 0, p: 0, bad: false};
          if $c == 40 then .d += 1 | .p = $c
          elif $c == 41 then .d -= 1 | .p = $c
          elif $c == 124 and .p == 124 and .d == 0 then .bad = true | .p = 0
          else .p = $c end)) | .bad;
    [.jobs[] | .if // ""] | all(startswith($g) and (.[($g | length):] | top_level_or(.) | not))' >/dev/null ||
    fail "every job of ${preview} must open its if with ${preview_ref_guard}, followed only by && conditions (no top-level ||)"
  # A STALE COMMIT MUST NOT DEPLOY LAST. The concurrency group serialises runs but does not order them, so the deploy
  # job must, in a step BEFORE the `wrangler pages deploy` one, read the run's own branch head (read-only
  # `git ls-remote --exit-code --heads`), compare it with GITHUB_SHA and exit non-zero when they differ.
  json "${preview}" | jq -e '
    .jobs.deploy.steps as $steps
    | ([$steps | to_entries[] | select((.value.run // "") | contains("wrangler pages deploy")) | .key] | first) as $deploy_at
    | $deploy_at != null
      and ([$steps | to_entries[]
            | select(.key < $deploy_at)
            | select((.value.run // "") as $r
                | ($r | contains("git ls-remote --exit-code --heads \"https://github.com/${REPOSITORY}\" \"refs/heads/${BRANCH}\""))
                  and ($r | contains("!= \"${GITHUB_SHA}\""))
                  and ($r | contains("exit 1")))]
           | length > 0)' >/dev/null ||
    fail "${preview}: the deploy job must, before wrangler pages deploy, read the run branch head with git ls-remote --exit-code --heads, refuse (exit 1) unless it equals GITHUB_SHA (an older commit must not publish after a newer one)"
  # A RELEASE RUN'S DEPLOY MUST REFUSE A MOVED TAG the way it refuses a moved branch: a step before the upload reads the tag from the remote
  # (git ls-remote --exit-code --tags, peeled form too), compares it with GITHUB_SHA and exits 1 when they differ; the branch check is for a
  # branch ref only, so a tag run does not read a head that does not exist.
  json "${preview}" | jq -e '
    .jobs.deploy.steps as $steps
    | ([$steps | to_entries[] | select((.value.run // "") | contains("wrangler pages deploy")) | .key] | first) as $deploy_at
    | $deploy_at != null
      and ([$steps | to_entries[]
            | select(.key < $deploy_at)
            | select((.value.if // "") == "github.ref_type == '"'"'tag'"'"'"
                and ((.value.run // "") as $r
                  | ($r | contains("git ls-remote --exit-code --tags"))
                  and ($r | contains("refs/tags/${TAG}^{}"))
                  and ($r | contains("!= \"${GITHUB_SHA}\""))
                  and ($r | contains("exit 1"))))] | length > 0)
      and ([$steps | to_entries[] | select((.value.run // "") | contains("git ls-remote --exit-code --heads")) | .value.if // ""] | all(. == "github.ref_type != '"'"'tag'"'"'"))' >/dev/null ||
    fail "${preview}: the deploy job must refuse a moved release tag before wrangler pages deploy (git ls-remote --exit-code --tags, compared with GITHUB_SHA, exit 1), and read a branch head only when the ref is not a tag"
  # GITHUB SKIPS A JOB WITHOUT A STATUS FUNCTION WHEN ANY ANCESTOR (not only a direct need) WAS SKIPPED (actions/runner#2205). So a job that has a job
  # which can be skipped by mode (one whose if names needs.gate.outputs.mode) in its ANCESTRY, computed here from the file's own needs, must carry
  # !failure() and !cancelled() after the ref guard and name every direct need's result == 'success'. Never a list of job names.
  json "${preview}" | jq -e '
    . as $w
    | def anc($j): (($w.jobs[$j].needs // []) | if type == "string" then [.] else . end) as $n | ($n + ($n | map(anc(.)) | add // [])) | unique;
    ([$w.jobs | to_entries[] | select((.value.if // "") | contains("needs.gate.outputs.mode ==")) | .key]) as $skippable
    | [$w.jobs | to_entries[]
        | select(.key != "gate" and .key != "outcome")
        | select(anc(.key) | any(. as $a | $skippable | index($a) != null))
        | select(
            (.value.if // "") as $if
            | (($if | contains("!failure()")) and ($if | contains("!cancelled()"))
               and ((.value.needs // []) | if type == "string" then [.] else . end | all(. as $n | $if | contains("needs.\($n).result == '"'"'success'"'"'")))) | not)
        | .key] == []' >/dev/null ||
    fail "${preview}: every job with a skippable job in its ancestry must have !failure() && !cancelled() and each direct need's result == 'success' in its if (GitHub skips it otherwise, green): $(json "${preview}" | jq -r '. as $w | def anc($j): (($w.jobs[$j].needs // []) | if type == "string" then [.] else . end) as $n | ($n + ($n | map(anc(.)) | add // [])) | unique; ([$w.jobs | to_entries[] | select((.value.if // "") | contains("needs.gate.outputs.mode ==")) | .key]) as $s | [$w.jobs | to_entries[] | select(.key != "gate" and .key != "outcome") | select(anc(.key) | any(. as $a | $s | index($a) != null)) | select(((.value.if // "") as $if | (($if | contains("!failure()")) and ($if | contains("!cancelled()")) and ((.value.needs // []) | if type == "string" then [.] else . end | all(. as $n | $if | contains("needs.\($n).result == '"'"'success'"'"'")))) | not)) | .key] | join(", ")')"
  # served-app EXPECTS the commit `verify` hands on (`serves`: this run's own, or the live one when a newer release overtook it), never GITHUB_SHA: it
  # needs verify, names its result, reads SERVES by env and refuses an empty or odd one; verify writes `serves` (through its checked helper) on every
  # path that ends with exit 0 or skip=false, i.e. once for each `skip=` line it writes.
  json "${preview}" | jq -e '
    .jobs["served-app"] as $s
    | .jobs.verify as $v
    | ($s.needs | index("verify")) != null
    and ($s.if | contains("needs.verify.result == '"'"'success'"'"'"))
    and (($s.steps | map(.run // "") | join("\n")) as $r
         | ($r | contains("--commit \"${SERVES}\"")) and (($r | contains("GITHUB_SHA")) | not) and ($r | contains("=~ ^[0-9a-f]{40}$")))
    and ([$s.steps[] | .env // {} | .SERVES] | any(. == "${{ needs.verify.outputs.serves }}"))
    and ($v.outputs.serves == "${{ steps.live.outputs.serves }}")
    and (([$v.steps[] | .run // ""] | join("\n")) as $r
         | ([$r | scan("serves \"\\$\\{(AFTER|live)\\}\"")] | length) == ([$r | scan("echo \"skip=")] | length)
           and ($r | contains("serves() {")) and ($r | contains("=~ ^[0-9a-f]{40}$")))' >/dev/null ||
    fail "${preview}: served-app must take the commit to expect from verify's 'serves' output (needs verify, result in its if, SERVES by env, empty or odd = red, never GITHUB_SHA), and verify must write serves in every path that ends with exit 0 or skip=false"
  # THE RUN CANNOT BE GREEN WITHOUT THE APP: the last job `outcome` runs whatever happened (after the ref guard, always()), holds no checkout, no
  # secret, no environment and no permission, and is red unless deploy AND served-app (a preview also publish-build) succeeded when the gate said so.
  json "${preview}" | jq -e '
    .jobs.outcome as $o
    | $o != null
      and ($o.if | startswith("'"${preview_ref_guard}"'") and contains("&& always()"))
      and ($o.permissions == {})
      and ($o | has("environment") | not)
      and (($o | tostring | contains("secrets.")) | not)
      and ([$o.steps[] | has("uses")] | any | not)
      and ($o["timeout-minutes"] == 5)
      and ((["gate", "deploy", "served-app", "publish-build"] - ($o.needs // [])) == [])
      and ([$o.steps[] | .env // {}] | add | (.GATE == "${{ needs.gate.result }}" and .DEPLOY_FLAG == "${{ needs.gate.outputs.deploy }}" and .WAY == "${{ needs.gate.outputs.mode }}"
          and .DEPLOY == "${{ needs.deploy.result }}" and .SERVED == "${{ needs.served-app.result }}" and .PUBLISH == "${{ needs.publish-build.result }}"))
      and ([$o.steps[] | .run // ""] | any(contains("[[ ${DEPLOY} == success ]]") and contains("[[ ${SERVED} == success ]]") and contains("${PUBLISH} != success") and contains("[[ ${GATE} != success ]]") and contains("exit 1")))' >/dev/null ||
    fail "${preview}: the last job 'outcome' must run always() after the ref guard, hold no checkout, secret, environment or permission, and be RED unless gate, deploy and served-app (and publish-build on a preview) all say success"
  # THE LAST LOOK, INSIDE THE SERIALISED DEPLOY JOB (no checkout: curl, jq and git ls-remote only), right before the upload:
  # (a) the project's canonical_deployment id is read again with the token, in a step of its own, and compared with the id `verify` approved ("none"
  #     counts as a value); different or unreadable exits 1, and says to re-run ALL jobs; `verify` hands that id on as a job output;
  # (b) on a preview run, no stable tag of the app's major may exist by now (git ls-remote --tags, exit 1 when one does or the read fails).
  json "${preview}" | jq -e '
    .jobs.deploy.steps as $steps
    | ([$steps | to_entries[] | select((.value.run // "") | contains("wrangler pages deploy")) | .key] | first) as $deploy_at
    | .jobs.verify.outputs.deployment == "${{ steps.live.outputs.deployment }}"
      and ([$steps | to_entries[]
            | select(.key < $deploy_at)
            | select(((.value.env // {}) | tostring | contains("secrets.CLOUDFLARE_PAGES_V5_API_TOKEN"))
                and ((.value.env // {}).APPROVED == "${{ needs.verify.outputs.deployment }}")
                and ((.value.run // "") as $r
                  | ($r | contains("canonical_deployment"))
                  and ($r | contains("--header @-"))
                  and ($r | contains("${current} == \"${APPROVED}\""))
                  and ($r | contains("re-run ALL jobs"))
                  and ($r | contains("exit 1"))))] | length == 1)' >/dev/null ||
    fail "${preview}: deploy must, in a step of its own before wrangler pages deploy, read the project's canonical_deployment id again and compare it with the one verify approved (verify outputs it), failing with 're-run ALL jobs'"
  json "${preview}" | jq -e '
    .jobs.deploy.steps as $steps
    | ([$steps | to_entries[] | select((.value.run // "") | contains("wrangler pages deploy")) | .key] | first) as $deploy_at
    | ([$steps | to_entries[]
        | select(.key < $deploy_at)
        | select((.value.if // "") | startswith("github.ref_type != '"'"'tag'"'"'"))
        | select((.value.run // "") as $r | ($r | contains("git ls-remote --tags")) and ($r | contains(">= MAJOR")) and ($r | contains("exit 1")))] | length == 1)' >/dev/null ||
    fail "${preview}: on a preview run, deploy must look for a stable tag of the app's major (git ls-remote --tags) before wrangler pages deploy and exit 1 when one exists"
  # ON A RELEASE RUN `project` AND `verify` COME AFTER `wait-release`, not beside its 50 minutes (a preview run does not wait).
  json "${preview}" | jq -e '
    (.jobs.project.needs | index("wait-release") != null)
    and (.jobs.project.if | contains("needs.wait-release.result == '"'"'success'"'"'") and contains("needs.gate.outputs.mode == '"'"'preview'"'"'"))
    and (.jobs.verify.needs | index("project") != null)' >/dev/null ||
    fail "${preview}: on a release run project (and so verify) must wait for wait-release; on a preview run they do not"
  # A RELEASE THAT CANNOT GO LIVE IS RED, never a quiet green: the gate and verify run pwa-live-is-newer-release.sh (the one green case) and otherwise exit 1.
  json "${preview}" | jq -e '
    ([.jobs.gate.steps[] | select(.id == "rule") | .run] | any(contains("pwa-live-is-newer-release.sh") and contains("exit 1") and contains("MODE} == release")))
    and ([.jobs.verify.steps[] | select(.id == "live") | .run] | any(contains("pwa-live-is-newer-release.sh") and contains("MODE} == release") and contains("fail \"the live")))' >/dev/null ||
    fail "${preview}: in release mode the gate and verify must go RED when the live commit is behind or diverged (way out in the text), except when a newer release is live (pwa-live-is-newer-release.sh)"
  # THE PREVIEW ENDS WITH THE TAG: the gate script reads the tags with git ls-remote --tags.
  [[ ! -f scripts/ci/pwa-app-gate.sh ]] || rg -q 'git ls-remote --tags' scripts/ci/pwa-app-gate.sh ||
    fail "scripts/ci/pwa-app-gate.sh must end the preview as soon as a stable tag of the app's major exists (git ls-remote --tags), not only a public release"
  # A RELEASE MUST BE PUBLIC FIRST: `deploy` needs the read-only `wait-release` job, which holds no secret, runs only for a release and runs
  # pwa-release-public.sh; and the rolling build's search runs for the preview alone, while its publishing runs with that build, or for the release that is live now.
  json "${preview}" | jq -e '
    (.jobs.deploy.needs | index("wait-release") != null)
    and (.jobs["wait-release"] | (.if | contains("needs.gate.outputs.mode == '"'"'release'"'"'"))
        and ((tostring | contains("secrets.")) | not) and (has("environment") | not)
        and ([.steps[]?.run // ""] | any(contains("./scripts/ci/pwa-release-public.sh"))))
    and (.jobs["public-build"].if | contains("needs.gate.outputs.mode == '"'"'preview'"'"'"))
    and (.jobs["publish-build"].if | contains("(needs.public-build.result == '"'"'success'"'"' || (needs.gate.outputs.mode == '"'"'release'"'"' && needs.public-build.result == '"'"'skipped'"'"' && needs.verify.outputs.serves == github.sha))"))
    and (.jobs.gate.steps | map(select(.run == "./scripts/ci/pwa-app-gate.sh")) | length == 1)' >/dev/null ||
    fail "${preview}: deploy must need wait-release (no secret, no environment, runs pwa-release-public.sh for a release only), public-build must run for the preview way alone and publish-build only with its build or for a release, and the gate must run pwa-app-gate.sh"
  # NO GROUP AROUND A WAITING RUN: the workflow has no top-level concurrency (a release run waits up to ~85 minutes for its release); only
  # the `deploy` job holds the group.
  json "${preview}" | jq -e 'has("concurrency") | not' >/dev/null ||
    fail "${preview}: no workflow-level concurrency (a run that waits for a release would hold every preview push behind it); the group is on the deploy job"
  json "${preview}" | jq -e '.jobs.deploy.concurrency == {"group": "pwa-pages-v5", "cancel-in-progress": false}' >/dev/null ||
    fail "${preview}: the deploy job must hold the pwa-pages-v5 group, never cancelled"
  # THE PROJECT -> VERIFY -> DEPLOY CHAIN IS THE AUTHORITY ON "NEVER BACKWARDS". GitHub can re-run `deploy` alone on a
  # stale gate result, so BEFORE the upload (1) the `project` job, which holds the Cloudflare token and has no checkout
  # (no `./scripts/`), reads the project's production deployment from the Pages API (canonical_deployment) and hands
  # it on as an artifact, and (2) the `verify` job, which holds no secret at all (the pushed commit's scripts run
  # there), proves the signed record and asks git whether the live commit is an ancestor (`merge-base --is-ancestor`).
  # `deploy` needs both, and every hand-off artifact is named with the run attempt, so a deploy-only re-run finds
  # nothing of an earlier attempt's decision and fails closed.
  json "${preview}" | jq -e '
    ([.jobs.project.steps[]?
       | select((.run // "") as $r
           | ((.env // {}) | tostring | contains("secrets.CLOUDFLARE_PAGES_V5_API_TOKEN"))
             and ($r | contains("api.cloudflare.com/client/v4/accounts/"))
             and ($r | contains("canonical_deployment"))
             and (($r | contains("./scripts/")) | not))]
      | length > 0)
    and ([.jobs.verify.steps[]?
          | select((.run // "") as $r
              | (((.env // {}) | tostring | contains("secrets.")) | not)
                and (($r | contains("CLOUDFLARE")) | not)
                and ($r | contains("verify-pwa-release.sh"))
                and ($r | contains("merge-base --is-ancestor"))
                and ($r | contains("fail")))]
         | length > 0)
    and ((.jobs.verify | tostring | contains("secrets.")) | not)
    and ((.jobs.verify.needs // []) | index("project") != null)
    and ((.jobs.deploy.needs // []) | (index("project") != null and index("verify") != null))
    and ([.jobs.verify.steps[], .jobs.deploy.steps[], .jobs.project.steps[] | (.with.name // empty) | select(startswith("pages-project") or startswith("pwa-release-verified"))]
         | length > 0 and all(endswith("-${{ github.run_attempt }}")))' >/dev/null ||
    fail "${preview}: before the upload, the project job (token, no checkout) must read the production deployment from the Cloudflare Pages API, then the verify job (no secret, no Cloudflare variable) must verify the signed record and refuse (git merge-base --is-ancestor) a commit that is not a descendant of it; deploy must need both, and their hand-off artifacts must be named with github.run_attempt (a re-run of the deploy job alone must not reuse a stale decision, and the token must not reach the pushed commit's scripts)"
  json "${preview}" | jq -e '(.jobs.sign.environment == "pwa-release-v5") and (.jobs.deploy.environment == "pwa-deploy-v5") and (.jobs.project.environment == "pwa-deploy-v5") and ((.jobs.verify.environment // null) == null)' >/dev/null ||
    fail "${preview}: sign must use pwa-release-v5, project and deploy pwa-deploy-v5, and verify no environment"
  json "${preview}" | jq -e '[.jobs | to_entries[] | select(.key != "publish-build" and .key != "outcome") | .value.permissions // {} | .["contents"] // "none"] | all(. == "read")' >/dev/null ||
    fail "${preview} may only read contents, but for its publish-build job"
  # THE APP AND THE PUBLIC TEST BUILD MOVE TOGETHER (4e): found before the deploy, public only after it.
  json "${preview}" | jq -e '
    .jobs["public-build"] as $find | .jobs["publish-build"] as $publish
    | ($find.permissions == {contents: "read", actions: "read"})
      and ($find | tostring | test("secrets\\.|\"environment\"") | not)
      and (.jobs.deploy.needs | index("public-build") != null)
      and ([.jobs[] | has("continue-on-error")] | any | not)
      and ($publish.permissions == {contents: "write"})
      and ($publish | tostring | test("secrets\\.|\"environment\"") | not)
      and ($publish.needs | index("public-build") != null and index("deploy") != null)
      and ($publish.if | test("always\\(") | not)
      and ($publish.if | contains("needs.deploy.result == '"'"'success'"'"'"))
      and ($find.outputs.checked == "${{ steps.checked.outputs.artifact-id }}")
      and ([$publish.steps[] | select(.uses // "" | startswith("actions/download-artifact")) | .with["artifact-ids"]] == ["${{ needs.public-build.outputs.checked }}", "${{ needs.public-build.outputs.checked }}"])' >/dev/null ||
    fail "${preview}: publish-build must be the one writer (contents: write alone, no secret, no environment), on the copy public-build checked and only after deploy succeeded; deploy must need public-build"
  # The deploy holds a Pages-only token of its own, in its own environment: never the repository-level production token.
  if rg -q 'secrets\.CLOUDFLARE_API_TOKEN|secrets\.CLOUDFLARE_ACCOUNT_ID' "${preview}"; then
    fail "${preview} must not read the repository-level CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID; use the CLOUDFLARE_PAGES_V5_* secrets of pwa-deploy-v5"
  fi
  rg -q 'secrets\.CLOUDFLARE_PAGES_V5_API_TOKEN' "${preview}" ||
    fail "${preview} must deploy with secrets.CLOUDFLARE_PAGES_V5_API_TOKEN"
fi

# 4b. The try app workflow (`pwa-pages-try.yaml`): one try app per pull request, dispatched from the BASE branch. It is held to
# the preview's rules, adapted: the ref is `rebuild/5.0-after` (and only a `workflow_dispatch` event runs a job; the push
# trigger exists only so GitHub registers the file), the ONLY job that checks out PR code (`build`) holds no secret and no
# environment, and the jobs that hold the try key or the try Cloudflare token run base code or none (section 5 holds the token
# jobs to "no checkout"; token-jobs.sh pins their whole execution surface).
if [[ -f ${try_app} ]]; then
  triggers "${try_app}" | jq -e 'keys == ["push","workflow_dispatch"] and .push.branches == ["rebuild/5.0-after"] and ((.push | has("tags")) | not) and ((.push | has("paths")) | not)' >/dev/null ||
    fail "${try_app} must be triggered only by workflow_dispatch and a push to rebuild/5.0-after (the push only registers the workflow; every job is skipped unless the event is workflow_dispatch)"
  triggers "${try_app}" | jq -e '(.workflow_dispatch.inputs | keys) == ["pr"] and .workflow_dispatch.inputs.pr.required == true and .workflow_dispatch.inputs.pr.type == "string"' >/dev/null ||
    fail "${try_app}: workflow_dispatch must take exactly one required string input, pr"
  # Every job opens with the exact guard (the base ref AND a dispatch event) and only `&&` may follow it.
  json "${try_app}" | jq -e --arg g "${try_ref_guard}" '
    def top_level_or($s):
      ($s | gsub("'"'"'[^'"'"']*'"'"'"; "'"''"'")) as $t
      | (reduce ($t | explode[]) as $c ({d: 0, p: 0, bad: false};
          if $c == 40 then .d += 1 | .p = $c
          elif $c == 41 then .d -= 1 | .p = $c
          elif $c == 124 and .p == 124 and .d == 0 then .bad = true | .p = 0
          else .p = $c end)) | .bad;
    [.jobs[] | .if // ""] | length > 0 and all(startswith($g) and (.[($g | length):] | top_level_or(.) | not))' >/dev/null ||
    fail "every job of ${try_app} must open its if with ${try_ref_guard}, followed only by && conditions (no top-level ||)"
  # The run is titled by its pull request: the supervisor (fy-try) finds its run by that exact title.
  json "${try_app}" | jq -e '."run-name" == "try PR ${{ inputs.pr }}"' >/dev/null ||
    fail "${try_app}: run-name must be exactly 'try PR \${{ inputs.pr }}' (fy-try matches the run by that title)"
  # The jobs, and what each may hold.
  json "${try_app}" | jq -e '.jobs | keys == ["build","deploy","project","resolve","sign","verify"]' >/dev/null ||
    fail "${try_app} must have exactly the jobs resolve, build, sign, project, verify and deploy"
  json "${try_app}" | jq -e '
    (.jobs.sign.environment == "pwa-release-try") and (.jobs.deploy.environment == "pwa-deploy-try") and (.jobs.project.environment == "pwa-deploy-try")
    and ((.jobs.resolve.environment // null) == null) and ((.jobs.build.environment // null) == null) and ((.jobs.verify.environment // null) == null)' >/dev/null ||
    fail "${try_app}: sign must use pwa-release-try, project and deploy pwa-deploy-try, and resolve, build and verify no environment"
  # ONLY `build` checks out PR code (by the RESOLVED merge commit's id, not by the merge ref, which can lag the API), and it
  # holds no secret at all (GITHUB_TOKEN included: it is not even read there).
  json "${try_app}" | jq -e '
    ([.jobs.build.steps[] | select((.uses // "") | startswith("actions/checkout"))
        | select((.with.ref // "") == "${{ needs.resolve.outputs.merge_sha }}" and (.with["persist-credentials"] == false))] | length == 1)
    and ((.jobs.build | tostring | test("secrets\\.|github\\.token"; "i")) | not)
    and ([.jobs | to_entries[] | select(.key != "build") | .value.steps[]? | select((.uses // "") | startswith("actions/checkout"))
        | select((.with.ref // null) != null)] | length == 0)
    and ([.jobs | to_entries[] | .value | tostring | select(test("refs/pull/"))] | length == 0)' >/dev/null ||
    fail "${try_app}: only the build job may check out PR code (the resolved merge commit by id, persist-credentials: false) and it must hold no secret; every other job checks out the base (no ref) or nothing"
  # Every job but resolve and the PR-less hand-offs requires the resolved pull request in its FIRST step, and the number is
  # checked against the one pattern.
  json "${try_app}" | jq -e '[.jobs[] | .steps[0].run // ""] | all(contains("^[1-9][0-9]{0,6}$"))' >/dev/null ||
    fail "${try_app}: the first step of every job must require pr to match ^[1-9][0-9]{0,6}$"
  # THE ORIGIN IS NEVER DERIVED BY THE BUILD JOB: resolve derives it from the validated number, and every other job takes it from resolve.
  json "${try_app}" | jq -e '
    ([.jobs | to_entries[] | select(.key != "resolve" and .key != "project" and .key != "deploy") | .value.env.FY_HOSTED_APP_ORIGIN // null] | all(. == "${{ needs.resolve.outputs.origin }}"))
    and ([.jobs.resolve.steps[].run // ""] | any(contains("origin=https://try-pr-${PR}.ferretry-try.pages.dev")))' >/dev/null ||
    fail "${try_app}: build, sign and verify must take FY_HOSTED_APP_ORIGIN from needs.resolve.outputs.origin, which resolve derives from the validated number"
  # resolve: read-only, no secret, no checkout; it reads the PR and refuses one that is not open or not aimed at the base.
  json "${try_app}" | jq -e '
    (.jobs.resolve.permissions == {"contents": "read", "pull-requests": "read"})
    and ([.jobs.resolve.steps[] | select((.uses // "") != "")] | length == 0)
    and ((.jobs.resolve | tostring | test("secrets\\."; "i")) | not)
    and ([.jobs.resolve.steps[].run // ""] | any(contains("repos/${REPOSITORY}/pulls/${PR}") and contains("[[ ${base} == rebuild/5.0-after ]]") and contains("[[ ${state} == open ]]") and contains("merge_commit_sha") and contains("GitHub has not made a merge commit")
       and contains("head.repo.full_name") and contains("[[ ${head_repo} == \"${REPOSITORY}\" ]]") and contains("a try app is built only for a branch of")))' >/dev/null ||
    fail "${try_app}: resolve must read the PR through the API (contents and pull-requests read only, no checkout, no action, no secret), require it open, from a branch of this repository (head.repo.full_name is the repository: a fork or a deleted fork is refused) and aimed at rebuild/5.0-after, and name its merge_commit_sha"
  # sign names the RESOLVED merge commit (its own checkout is the base and cannot say it) and this run's number.
  json "${try_app}" | jq -e '([.jobs.sign.steps[].run // ""] | any(contains("sign-pwa-release.sh") and contains("--sequence \"${GITHUB_RUN_NUMBER}\"") and contains("--commit \"${MERGE_SHA}\"")))
    and (([.jobs.sign.steps[].run // ""] | any(contains("GITHUB_SHA"))) | not)' >/dev/null ||
    fail "${try_app}: sign must sign with --sequence \"\${GITHUB_RUN_NUMBER}\" and --commit \"\${MERGE_SHA}\" (the resolved merge commit), never GITHUB_SHA"
  json "${try_app}" | jq -e '([.jobs.verify.steps[].run // ""] | any(contains("check-pwa-release.sh") and contains("--commit \"${MERGE_SHA}\"") and contains("verify-pwa-release.sh")))
    and (([.jobs.verify.steps[].run // ""] | any(contains("GITHUB_SHA"))) | not)' >/dev/null ||
    fail "${try_app}: verify must check the release against --commit \"\${MERGE_SHA}\" (the resolved merge commit), never GITHUB_SHA"
  # NEVER BACKWARDS, PER BRANCH: project reads the latest deployment of THIS PR's branch with the token and no checkout; verify
  # (no secret) proves its signed record and requires only a higher run number (no ancestry rule); deploy needs both, reads the
  # branch again before the upload, refuses a PR that moved on, and uploads to the PR's own branch alias.
  json "${try_app}" | jq -e '
    ([.jobs.project.steps[]?
       | select((.run // "") as $r
           | ((.env // {}) | tostring | contains("secrets.CLOUDFLARE_PAGES_TRY_API_TOKEN"))
             and ($r | contains("/pages/projects/ferretry-try/deployments"))
             and ($r | contains("try-pr-${PR}"))
             and ($r | contains("latest_stage"))
             and (($r | contains("./scripts/")) | not))]
      | length > 0)
    and ([.jobs.verify.steps[]?
          | select((.run // "") as $r
              | (((.env // {}) | tostring | contains("secrets.")) | not)
                and (($r | contains("CLOUDFLARE")) | not)
                and ($r | contains("verify-pwa-release.sh"))
                and ($r | contains("SEQUENCE <= live_sequence"))
                and (($r | contains("merge-base")) | not)
                and ($r | contains("fail")))]
         | length > 0)
    and ((.jobs.verify | tostring | contains("secrets.")) | not)
    and ((.jobs.verify.needs // []) | index("project") != null)
    and ((.jobs.deploy.needs // []) | (index("project") != null and index("verify") != null))
    and ([.jobs.deploy.steps[] | select((.uses // "") | startswith("actions/download-artifact")) | .with | has("name")] | any | not)
    and ([.jobs.project.steps[], .jobs.verify.steps[] | select((.with.name // "") | startswith("pages-branch"))] | length == 0)
    and (.jobs.project.outputs.decision == "${{ steps.branch.outputs.decision }}")
    and ([.jobs.verify.steps[] | select((.env.DECISION // "") == "${{ needs.project.outputs.decision }}")] | length > 0)
    and ([.jobs.deploy.steps[] | select((.env.DECISION // "") == "${{ needs.project.outputs.decision }}")] | length > 0)
    and ([.jobs.verify.steps[] | select(.id == "verified" and ((.uses // "") | startswith("actions/upload-artifact")))] | length == 1)
    and (.jobs.verify.outputs.verified_id == "${{ steps.verified.outputs.artifact-id }}")
    and ([.jobs.deploy.steps[] | select((.uses // "") | startswith("actions/download-artifact"))
          | select(.with["artifact-ids"] == "${{ needs.verify.outputs.verified_id }}")] | length == 1)' >/dev/null ||
    fail "${try_app}: the project job (token, no checkout) must read the latest deployment of try-pr-<n> from the Cloudflare Pages API, the verify job (no secret, no Cloudflare variable) must verify its signed record and require a higher run number (no ancestry rule), deploy must need both, and every hand-off must be bound to this attempt's producer: the decision is project's job output and the verified bytes are downloaded by the artifact id verify outputs, never by an artifact name"
  json "${try_app}" | jq -e '
    .jobs.deploy.steps as $steps
    | ([$steps | to_entries[] | select((.value.run // "") | contains("wrangler pages deploy")) | .key] | first) as $deploy_at
    | $deploy_at != null
      and ([$steps | to_entries[] | select(.key < $deploy_at)
            | select((.value.run // "") as $r
                | ($r | contains("repos/${REPOSITORY}/pulls/${PR}"))
                  and ($r | contains("!= \"${MERGE_SHA}\""))
                  and ($r | contains("head.repo.full_name"))
                  and ($r | contains("!= \"${REPOSITORY}\""))
                  and ($r | contains("exit 1")))] | length > 0)
      and ([$steps | to_entries[] | select(.key < $deploy_at)
            | select((.value.run // "") as $r
                | ($r | contains("/pages/projects/ferretry-try/deployments"))
                  and ($r | contains("!= \"${decided}\""))
                  and ($r | contains("exit 1")))] | length > 0)
      and ($steps[$deploy_at].run | contains("--project-name=ferretry-try") and contains("--branch=\"try-pr-${PR}\""))' >/dev/null ||
    fail "${try_app}: the deploy job must, before wrangler pages deploy, re-read the PR and refuse (exit 1) unless it is open, from a branch of this repository and its merge commit is \${MERGE_SHA}, re-read the branch's latest deployment and refuse unless it is the one verify decided on, and then deploy to --project-name=ferretry-try --branch=\"try-pr-\${PR}\" only"
  # Least privilege: contents read everywhere; pull-requests read only where the PR is read (resolve, deploy); nothing writes.
  json "${try_app}" | jq -e '
    ([.jobs[] | .permissions // {} | .["contents"] // "none"] | all(. == "read"))
    and ([.jobs | to_entries[] | .value.permissions // {} | to_entries[] | select(.value != "read")] | length == 0)
    and ([.jobs | to_entries[] | select((.value.permissions // {}) | has("pull-requests")) | .key] | sort == ["deploy","resolve"])' >/dev/null ||
    fail "${try_app} may only read contents, and read pull-requests only in resolve and deploy"
  # The concurrency group is per PR for a dispatch, never global; a push run (which does nothing) gets a group of its own.
  json "${try_app}" | jq -e '.concurrency."cancel-in-progress" == false and .concurrency.group == "${{ github.event_name == '"'"'workflow_dispatch'"'"' && format('"'"'try-pr-{0}'"'"', inputs.pr) || format('"'"'{0}-{1}'"'"', github.event_name, github.run_id) }}"' >/dev/null ||
    fail "${try_app}: concurrency.group must be per pull request (try-pr-<inputs.pr>) for a dispatch and unique per run (event name and run id) otherwise, and never cancel a run half way"
  # The try deploy holds the try app's own token, never a repository-level one or another app's.
  if rg -q 'secrets\.CLOUDFLARE_API_TOKEN|secrets\.CLOUDFLARE_ACCOUNT_ID|secrets\.CLOUDFLARE_PAGES_V5' "${try_app}"; then
    fail "${try_app} must not read the repository-level or the preview's Cloudflare secrets; use the CLOUDFLARE_PAGES_TRY_* secrets of pwa-deploy-try"
  fi
  rg -q 'secrets\.CLOUDFLARE_PAGES_TRY_API_TOKEN' "${try_app}" ||
    fail "${try_app} must deploy with secrets.CLOUDFLARE_PAGES_TRY_API_TOKEN"
  # The deploy never prints the per-deployment address.
  json "${try_app}" | jq -e '[.jobs.deploy.steps[] | select((.run // "") | contains("wrangler pages deploy")) | .run]
    | length == 1 and all(contains(">\"${log}\" 2>&1") and contains("(per-deployment address hidden)"))' >/dev/null ||
    fail "${try_app}: wrangler's output must go to a file and be shown with the per-deployment address hidden (only the branch alias is printed)"
fi

# 4c. The model feed (`model-feed.yaml`): the hourly signed model list, run from `rebuild/5.0-after` because nothing changes
# on main until 4.x retires, and a `schedule` fires only from the default branch. Its `clock` job waits on an environment
# wait timer and dispatches the next run (packages/plugins/feed/scripts/clock.sh); the push trigger registers the file
# and restarts a stopped clock. The token jobs (`sign`, `deploy`) are pinned by token-jobs.sh as well.
if [[ -f ${feed_workflow} ]]; then
  triggers "${feed_workflow}" | jq -e 'keys == ["push","workflow_dispatch"] and .push.branches == ["rebuild/5.0-after"] and ((.push | has("tags")) | not) and ((.push | has("paths")) | not) and ((.push | has("branches-ignore")) | not)' >/dev/null ||
    fail "${feed_workflow} must be triggered only by workflow_dispatch and a push to rebuild/5.0-after (no schedule: it fires only from the default branch)"
  json "${feed_workflow}" | jq -e --arg g "${feed_ref_guard}" '
    def top_level_or($s):
      ($s | gsub("'"'"'[^'"'"']*'"'"'"; "'"''"'")) as $t
      | (reduce ($t | explode[]) as $c ({d: 0, p: 0, bad: false};
          if $c == 40 then .d += 1 | .p = $c
          elif $c == 41 then .d -= 1 | .p = $c
          elif $c == 124 and .p == 124 and .d == 0 then .bad = true | .p = 0
          else .p = $c end)) | .bad;
    [.jobs[] | .if // ""] | length > 0 and all(startswith($g) and (.[($g | length):] | top_level_or(.) | not))' >/dev/null ||
    fail "every job of ${feed_workflow} must open its if with ${feed_ref_guard}, followed only by && conditions (no top-level ||)"
  json "${feed_workflow}" | jq -e '.jobs | keys == ["clock","deploy","poll","sign","start"]' >/dev/null ||
    fail "${feed_workflow} must have exactly the jobs start, poll, sign, deploy and clock"
  json "${feed_workflow}" | jq -e '
    [.jobs | to_entries[] | select(.value.environment != null) | {key, env: (.value.environment | if type == "object" then .name else . end)}]
    | sort_by(.key) == [{key: "clock", env: "model-feed-clock"}, {key: "deploy", env: "pwa-deploy-try"}, {key: "sign", env: "model-feed"}]' >/dev/null ||
    fail "${feed_workflow}: only sign (model-feed), deploy (pwa-deploy-try) and clock (model-feed-clock) may use an environment, one each"
  # The deploy job holds only the try Pages credentials (no repository-level token, no other environment's), and no checkout.
  json "${feed_workflow}" | jq -e '
    ([.jobs.deploy | tostring | scan("(?i)secrets\\.[A-Za-z0-9_]+")] | length > 0 and all(test("^secrets\\.CLOUDFLARE_PAGES_TRY_(API_TOKEN|ACCOUNT_ID)$"; "i")))
    and ((.jobs.deploy | tostring | test("secrets\\[|toJSON|fromJSON|inherit"; "i")) | not)' >/dev/null ||
    fail "${feed_workflow}: the deploy job may read only secrets.CLOUDFLARE_PAGES_TRY_API_TOKEN and secrets.CLOUDFLARE_PAGES_TRY_ACCOUNT_ID"
  json "${feed_workflow}" | jq -e '(.jobs.deploy | tostring | test("actions/checkout|\\./\\.github/actions"; "i")) | not' >/dev/null ||
    fail "${feed_workflow}: the deploy job holds the Cloudflare token and must have no checkout"
  json "${feed_workflow}" | jq -e '
    (.permissions // {} | tostring | test("write") | not)
    and ([.jobs | to_entries[] | select(.value.permissions | tostring | test("write")) | .key] == ["clock"])
    and (.jobs.clock.permissions == {"actions": "write", "contents": "read"})
    and ([.jobs[] | .permissions // "missing" | tostring | test("contents\":\"write")] | any | not)' >/dev/null ||
    fail "${feed_workflow}: only the clock may write, and only actions (to dispatch the next run); every job names its permissions"
  json "${feed_workflow}" | jq -e '.jobs.clock | (tostring | test("secrets") | not)' >/dev/null ||
    fail "${feed_workflow}: the clock job holds no secret"
fi

# 4d. The model feed's one-time key job (`model-feed-key.yaml`): the signing key is made in CI and handed to GitHub sealed
# (docs/model-catalog.md § Set up the key). It is dispatched from `rebuild/5.0-after` only; the push only registers the file.
if [[ -f ${feed_key_workflow} ]]; then
  triggers "${feed_key_workflow}" | jq -e 'keys == ["push","workflow_dispatch"] and .push.branches == ["rebuild/5.0-after"] and ((.push | has("tags")) | not) and ((.push | has("paths")) | not) and ((.push | has("branches-ignore")) | not)' >/dev/null ||
    fail "${feed_key_workflow} must be triggered only by workflow_dispatch and a push to rebuild/5.0-after (the push only registers the workflow; every job is skipped unless the event is workflow_dispatch)"
  json "${feed_key_workflow}" | jq -e --arg g "${feed_key_ref_guard}" '
    def top_level_or($s):
      ($s | gsub("'"'"'[^'"'"']*'"'"'"; "'"''"'")) as $t
      | (reduce ($t | explode[]) as $c ({d: 0, p: 0, bad: false};
          if $c == 40 then .d += 1 | .p = $c
          elif $c == 41 then .d -= 1 | .p = $c
          elif $c == 124 and .p == 124 and .d == 0 then .bad = true | .p = 0
          else .p = $c end)) | .bad;
    [.jobs[] | .if // ""] | length > 0 and all(startswith($g) and (.[($g | length):] | top_level_or(.) | not))' >/dev/null ||
    fail "every job of ${feed_key_workflow} must open its if with ${feed_key_ref_guard}, followed only by && conditions (no top-level ||)"
  json "${feed_key_workflow}" | jq -e '.jobs | keys == ["seal","verify"]' >/dev/null ||
    fail "${feed_key_workflow} must have exactly the jobs seal and verify"
  # seal: no checkout, no environment, no secret, and it reads GitHub's key from two pinned workflow-level values.
  json "${feed_key_workflow}" | jq -e '
    .jobs.seal
    | (has("environment") | not)
      and ((tostring | test("actions/checkout|\\./\\.github/actions"; "i")) | not)
      and ((tostring | test("secrets\\.|secrets\\[|toJSON|inherit"; "i")) | not)
      and (.permissions == {"attestations": "write", "id-token": "write"})
      and ((has("env")) | not)
      and ([.steps[] | (.env // {}) | keys[] | select(startswith("GITHUB_SECRETS"))] | length == 0)
      and ([.steps[] | .uses // empty] | all(test("^actions/(upload-artifact|attest-build-provenance)@[0-9a-f]{40}$")))' >/dev/null ||
    fail "${feed_key_workflow}: seal must have no checkout, no environment and no secret, write only its attestation (attestations and id-token), use only SHA-pinned upload-artifact and attest-build-provenance, and never override GITHUB_SECRETS_*"
  json "${feed_key_workflow}" | jq -e '
    (.env.GITHUB_SECRETS_KEY_ID // "" | tostring | test("^[0-9]+$"))
    and (.env.GITHUB_SECRETS_PUBLIC_KEY // "" | tostring | test("^[A-Za-z0-9+/]{43}=$"))' >/dev/null ||
    fail "${feed_key_workflow}: GITHUB_SECRETS_KEY_ID and GITHUB_SECRETS_PUBLIC_KEY must be pinned literals at workflow level, never an input or an expression (a dispatcher who chose the key would receive the plaintext private key)"
  # verify: the protected environment, one secret, no checkout, and the step that holds the key holds no write token.
  json "${feed_key_workflow}" | jq -e '
    .jobs.verify
    | ((.environment | if type == "object" then .name else . end) == "model-feed")
      and ([tostring | scan("(?i)secrets\\.[A-Za-z0-9_]+")] | unique == ["secrets.MODEL_FEED_SIGNING_KEY"])
      and ((tostring | test("actions/checkout|\\./\\.github/actions|secrets\\[|toJSON|inherit"; "i")) | not)
      and (.permissions == {"actions": "read", "attestations": "read", "contents": "read", "pull-requests": "write", "statuses": "write"})
      and ([.steps[] | select((.env // {} | tostring) | test("secrets\\.MODEL_FEED_SIGNING_KEY")) | (.env | tostring)] | all(test("github\\.token|GH_TOKEN") | not))' >/dev/null ||
    fail "${feed_key_workflow}: verify must use the model-feed environment, read only secrets.MODEL_FEED_SIGNING_KEY, have no checkout, hold only actions/attestations/contents read and pull-requests/statuses write, and its step with the key must hold no GitHub token"
  # Nothing in the key job takes a value from an input except the documented ones, and never into a command line unquoted.
  json "${feed_key_workflow}" | jq -e '[.jobs[] | .steps[] | .run // "" | select(test("\\$\\{\\{"))] | length == 0' >/dev/null ||
    fail "${feed_key_workflow}: no run step may interpolate an expression into its script; pass it through env"
fi

# 5. THE CLOUDFLARE TOKEN NEVER MEETS CHECKOUT CODE. A job of a PWA deploy workflow that can read a CLOUDFLARE secret
# has no `actions/checkout`, no action but the SHA-pinned `actions/download-artifact` and `actions/upload-artifact` (an
# allow-list: no local, remote-composite or third-party action), no reusable workflow (a job that passes `secrets: inherit`
# is a holder too) and no run step that names `nix`, `bun`, `bunx`, `npx`, `npm exec`, `npm x`, `git clone` or
# `gh repo clone`: the checkout's flake shellHook, bun resolution and scripts would otherwise run with the token in their
# environment. Wrangler there is installed from npm at ONE exact version (`WRANGLER_VERSION`, the same in both
# workflows), by a step that holds no secret, before any step that runs it.
# GitHub contexts are case-insensitive, so every regex below is matched with the `i` flag.
#   holder: a CLOUDFLARE secret by name or by bracket, the whole `secrets` context (toJSON / fromJson(toJson(...))), or a
#           job that passes ALL of them on (`secrets: inherit`, the reusable-workflow form).
#   any_secret: any secret at all (the job-level and workflow-level env, and the install step, must hold none).
#   allowed_uses: the ONLY actions a token job may use, pinned by full SHA: no remote composite, no third party.
#   forbidden_run: a package runner or a clone a token job's run step must not name.
holder_re='secrets\.cloudflare|secrets\[|tojson\(\s*secrets|"secrets":"inherit"'
any_secret_re='secrets\.|secrets\[|tojson\(\s*secrets'
allowed_uses_re='^actions/(download|upload)-artifact@[0-9a-f]{40}$'
forbidden_run_re='(^|[^A-Za-z0-9_./-])(nix|bun|bunx|npx|npm\s+(-\S+\s+)*(exec|x)|git\s+clone|gh\s+repo\s+clone)([^A-Za-z0-9_-]|$)'
#   worker_workflows: the two hosted-Worker workflows (relay-hosted, link-store-hosted) hold the SAME token. Their `build` job
#           has the checkout and holds no secret at all; their token jobs follow every rule above, and a `wrangler deploy` in
#           one must publish the handed-over module as it is (`--no-bundle`), never bundle anything itself.
#   wrangler_use_re: a wrangler INVOCATION, at the start of a line or after `;`, `&`, `|` or `(`: the bare
#           word, a path to it (`"$RUNNER_TEMP/wrangler/node_modules/.bin/wrangler" deploy`, quoted or not) or `node` on
#           its entry (`node .../wrangler.js deploy`, `node .../cli.js deploy`). Not the install's `wrangler@x`, and not
#           the word in a message or as an argument.
#   forbidden_exec_re: a token job runs nothing it did not install: no `bash`, `sh`, `dash`, `zsh`, `ksh`, `source`, `.` or
#           `node` on a file (`env` in front changes nothing, a path to the shell neither). `node -p` / `node -e` (inline
#           code, as the install's version check) are the only `node` it may use.
pages_workflows=("${preview}" "${try_app}")
worker_workflows=(.github/workflows/relay-hosted.yaml .github/workflows/link-store-hosted.yaml)
command_start="(^|[\n;&|(])[[:space:]]*(env[[:space:]]+(-[^[:space:]]+[[:space:]]+)*)?"
wrangler_use_re="(^|[\n;&|(])[[:space:]]*(node[[:space:]]+)?[\"']?([^[:space:]\"';&|()]*/)?(wrangler(\\.js)?|cli\\.js)[\"']?[[:space:]]"
forbidden_exec_re="${command_start}(([^[:space:]\"';&|()]*/)?(bash|sh|dash|zsh|ksh)|source|\\.)([[:space:]]|\$)|${command_start}([^[:space:]\"';&|()]*/)?node[[:space:]]+(?!-[pe][[:space:]]|--(print|eval)[[:space:]])"
# THE HAND-OFF IS NOT TRUSTED. A Worker workflow's `build` job runs the pushed commit's code and hands `deploy` a directory;
# the token job re-checks it BEFORE any step that has the token: exactly the expected files (`ls -A`: hidden ones too), a
# configuration whose keys are a subset of this list, `main` the bundle, `name` the pinned Worker. Nothing on the list makes
# wrangler run or read anything at deploy time: no `build` (a command), no `data_blobs` / `wasm_modules` / `text_blobs`
# (which read any path), no `rules`, no `no_bundle`, no `site`, no `assets`.
# shellcheck disable=SC2016 # a JSON key, not an expansion
handoff_keys='["$schema","compatibility_date","durable_objects","main","migrations","name","observability","services","vars","workers_dev"]'
handoff_worker_name() {
  case "$1" in
  .github/workflows/relay-hosted.yaml) echo ferretry-hosted-relay ;;
  .github/workflows/link-store-hosted.yaml) echo ferretry-hosted-link-store ;;
  esac
}
checkout_re='actions/checkout|\./\.github/actions|nix develop|(^|[^A-Za-z0-9_./-])(nix|bun|bunx|npx)([^A-Za-z0-9_-]|$)'
wrangler_versions=()
for workflow in "${worker_workflows[@]}"; do
  if [[ ! -f ${workflow} ]]; then
    fail "${workflow} is missing: it holds the production Cloudflare token, and this guard proves it never meets checkout code"
    continue
  fi
  # A job that has the checkout (or a local action, nix, bun) holds NO secret at all: not the token, not the tunnel pool.
  while IFS= read -r job; do
    fail "${workflow}: job ${job} runs checkout code (actions/checkout, a local action, nix, bun) and also reads a secret; the build job must hold none"
  done < <(json "${workflow}" | jq -r --arg checkout "${checkout_re}" --arg anysecret "${any_secret_re}" '
    .jobs // {} | to_entries[]
    | select(.value | tostring | test($checkout))
    | select(.value | tostring | test($anysecret; "i"))
    | .key')
  # A token job publishes exactly the module `build` fingerprinted: no bundling of its own.
  # Every deploy invocation (bare, by path, or `node` on its entry) carries `--no-bundle` on its own line: as many
  # `--no-bundle` deploys as deploys.
  json "${workflow}" | jq -e --arg holder "${holder_re}" --arg use "${wrangler_use_re}" '
    [.jobs // {} | to_entries[] | select(.value | tostring | test($holder; "i")) | .value.steps[]? | (.run // "")
     | select(test($use + "deploy"))]
    | all(([match($use + "deploy([[:space:]]|$)"; "g")] | length) == ([match($use + "deploy[[:space:]][^\n]*--no-bundle"; "g")] | length))' >/dev/null ||
    fail "${workflow}: a wrangler deploy in a token job must pass --no-bundle on the same line (it publishes the handed-over module as it is; a token job bundles nothing)"
  # THE HAND-OFF IS NOT TRUSTED (see handoff_keys). (1) The allow-list in the workflow is exactly the one above and no job or
  # step shadows it; (2) every token job that downloads the artifact verifies it in a step that comes after the download and
  # before any step with a secret; (3) `build` projects onto the allow-list and never copies the configuration whole.
  expected_name="$(handoff_worker_name "${workflow}")"
  json "${workflow}" | jq -e --argjson keys "${handoff_keys}" '
    (((.env.HANDOFF_CONFIG_KEYS // "") | try fromjson catch null) as $got
      | ($got | type) == "array" and ($got | sort) == ($keys | sort))
    and ([.jobs[] | ((.env // {}), (.steps[]? | .env // {})) | has("HANDOFF_CONFIG_KEYS")] | any | not)' >/dev/null ||
    fail "${workflow}: env.HANDOFF_CONFIG_KEYS must be exactly ${handoff_keys} (no build, data_blobs, wasm_modules or text_blobs), and no job or step may override it"
  json "${workflow}" | jq -e --arg name "${expected_name}" --arg anysecret "${any_secret_re}" '
    [.jobs[] | select(any(.steps[]?; (.uses // "") | startswith("actions/download-artifact")))] as $jobs
    | ($jobs | length) > 0 and ($jobs | all(
        .steps as $steps
        | ([$steps | to_entries[] | select((.value.uses // "") | startswith("actions/download-artifact")) | .key] | first) as $download_at
        | ([$steps | to_entries[] | select(((.value.env // {}) | tostring | test($anysecret; "i"))) | .key] | first) as $token_at
        | [$steps | to_entries[]
           | select(.key > $download_at and ($token_at == null or .key < $token_at))
           | select((.value.run // "") as $r
               | ($r | contains("listing=\"$(ls -A | "))
                 and ($r | contains("$HANDOFF_CONFIG_KEYS"))
                 and ($r | contains("(keys - $keys) == []"))
                 and ($r | contains(".main == \"worker.js\""))
                 and ($r | contains(".name == $name"))
                 and ($r | contains("--arg name " + $name + " "))
                 and ($r | contains("exit 1")))]
          | length > 0))' >/dev/null ||
    fail "${workflow}: the token job that downloads the build artifact must verify it, in a step after the download and before any step with a secret: ls -A is exactly the expected files, the configuration keys are a subset of \$HANDOFF_CONFIG_KEYS, .main == \"worker.js\" and --arg name ${expected_name} (the pinned Worker); the artifact is the pushed commit's output and is not trusted"
  json "${workflow}" | jq -e --arg checkout "${checkout_re}" '
    ([.jobs[] | select(tostring | test($checkout))] | length > 0)
    and ([.jobs[] | select(tostring | test($checkout))]
         | all(any(.steps[]?; (.run // "") as $r
             | ($r | contains("$HANDOFF_CONFIG_KEYS"))
               and ($r | contains("with_entries(select(.key as $k | $keys | index($k)))"))
               and ($r | contains(".main = \"worker.js\"")))))
    and ([.jobs[].steps[]? | (.run // "") | select(contains("--arg main"))] | length == 0)' >/dev/null ||
    fail "${workflow}: the build job must project the hosted configuration onto \$HANDOFF_CONFIG_KEYS (with_entries(select(.key as \$k | \$keys | index(\$k))) | .main = \"worker.js\"), never copy it whole"
done
for workflow in "${pages_workflows[@]}" "${worker_workflows[@]}"; do
  [[ -f ${workflow} ]] || continue
  holders="$(json "${workflow}" | jq -r --arg holder "${holder_re}" '
    .jobs // {} | to_entries[]
    | select(.value | tostring | test($holder; "i"))
    | .key')"
  [[ -n ${holders} ]] || fail "${workflow}: no job reads a CLOUDFLARE secret, so the deploy token check has nothing to prove (renamed secret?)"
  while IFS=$'\t' read -r job why; do
    fail "${workflow}: job ${job} holds the Cloudflare token and ${why}; the token must never meet checkout code (a token job has no checkout, local or third-party action, reusable workflow, nix, bun, bunx, npx, npm exec or clone)"
  done < <(json "${workflow}" | jq -r --arg holder "${holder_re}" --arg anysecret "${any_secret_re}" --arg allowed "${allowed_uses_re}" --arg runner "${forbidden_run_re}" --arg exec "${forbidden_exec_re}" '
    .jobs // {} | to_entries[]
    | select(.value | tostring | test($holder; "i"))
    | .key as $job
    | (if (.value.uses // null) != null then ["\($job)\tcalls a reusable workflow"] else [] end)
      + [(.value.steps // [])[]
         | if ((.uses // "") != "" and ((.uses // "") | test($allowed) | not)) then "\($job)\tuses \(.uses), which is not on the allow-list (actions/download-artifact and actions/upload-artifact pinned by a full commit SHA, nothing else)"
           elif ((.run // "") | test($runner)) then "\($job)\truns nix, bun, bunx, npx, npm exec, npm x, git clone or gh repo clone"
           elif ((.run // "") | test($exec)) then "\($job)\truns bash, sh, source or node on a file (a token job runs nothing it did not install)"
           else empty end]
      + (if ((.value.env // {}) | tostring | test($anysecret; "i")) then ["\($job)\tputs a secret in the job-level env (every step, the install included, would hold it)"] else [] end)
    | .[]')
  # Wrangler: exact version, installed by a secret-free step BEFORE the first step that runs it.
  version="$(json "${workflow}" | jq -r '.env.WRANGLER_VERSION // ""')"
  [[ ${version} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
    fail "${workflow}: env.WRANGLER_VERSION must be an exact x.y.z version, got '${version}'"
  wrangler_versions+=("${version}")
  json "${workflow}" | jq -e --arg anysecret "${any_secret_re}" '(.env // {}) | tostring | test($anysecret; "i") | not' >/dev/null ||
    fail "${workflow}: a secret at workflow level reaches every job, the install steps included"
  # Every deploy records the commit: wrangler outside a git checkout cannot read it, so the attribution is passed in. The
  # try app's run is for the base's commit but BUILDS the PR's test-merge commit, so it passes the resolved one instead.
  commit_hash_var=GITHUB_SHA
  [[ ${workflow} != "${try_app}" ]] || commit_hash_var=MERGE_SHA
  json "${workflow}" | jq -e --arg var "${commit_hash_var}" '[.jobs[].steps[]? | (.run // "") | select(test("wrangler pages deploy"))] | all(contains("--commit-hash=\"${" + $var + "}\""))' >/dev/null ||
    fail "${workflow}: a wrangler pages deploy step must pass --commit-hash=\"\${${commit_hash_var}}\" (there is no checkout in the token job, so wrangler cannot read the commit itself)"
  while IFS= read -r job; do
    json "${workflow}" | jq -e --arg job "${job}" --arg anysecret "${any_secret_re}" --arg use "${wrangler_use_re}" '
      .jobs[$job].steps as $steps
      | ([$steps | to_entries[] | select((.value.run // "") | test($use)) | .key] | first) as $use_at
      | ([$steps | to_entries[]
          | select((.value.run // "") as $r
              | ($r | contains("npm install")) and ($r | contains("wrangler@${WRANGLER_VERSION}")) and ($r | contains("--ignore-scripts"))
                and (((.value.env // {}) | tostring | test($anysecret + "|CLOUDFLARE"; "i")) | not))
          | .key] | first) as $install_at
      | $use_at == null or ($install_at != null and $install_at < $use_at)' >/dev/null ||
      fail "${workflow}: job ${job} runs wrangler without first installing it at the exact WRANGLER_VERSION (npm install --ignore-scripts wrangler@\${WRANGLER_VERSION}) in a step with no secret"
    json "${workflow}" | jq -e --arg job "${job}" '[.jobs[$job].steps[] | (.run // "") | scan("wrangler@[^ \"]*")] | all(. == "wrangler@${WRANGLER_VERSION}")' >/dev/null ||
      fail "${workflow}: job ${job} names a wrangler version other than \${WRANGLER_VERSION}"
  done <<<"${holders}"
done
if [[ -n "$(printf '%s\n' "${wrangler_versions[@]}" | sort -u | sed -n '2p')" ]]; then
  fail "the token-holding deploy workflows pin different wrangler versions (${wrangler_versions[*]}); they must agree"
fi

# 6. Casks/ and semantic-release are named only where they belong
for workflow in "${workflows[@]}"; do
  [[ ${workflow} == "${release}" || ${workflow} == "${cd_workflow}" || ${workflow} == .github/workflows/ci.yaml || ${workflow} == "${rolling}" ]] && continue
  if rg -q 'Casks/|semantic-release|goreleaser|gh release' "${workflow}"; then
    fail "${workflow} names Casks/, semantic-release, goreleaser or gh release; only CD and Release do"
  fi
done

bash "${script_dir}/release-guards/token-jobs.sh" || status=1
((status == 0)) || exit 1
echo "✅ every job of cd.yaml sits behind main-only, so a tag off main publishes nothing for commits made after this guard lands (a v* tag on a 5.0 commit made before this guard would still publish; no agent ever creates or pushes a tag); the preview deploys from rebuild/preview alone, a try app only from a dispatch on rebuild/5.0-after, and the model feed only from rebuild/5.0-after"
