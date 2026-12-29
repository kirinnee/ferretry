#!/usr/bin/env bash
set -euo pipefail

# AGENT-RUN, ONCE, NO OWNER STEP: sets up the signed model feed (https://ferretry-feed.pages.dev) with the owner's existing
# `gh` login. The private signing key is made in CI and handed to GitHub sealed, so it never passes through this machine, a
# person or an agent (docs/model-catalog.md § Set up the key).
#
#   scripts/local/bootstrap-model-feed.sh [--dry-run] [--repo <owner/name>] [--slot current|next] [--force]
#
#   --dry-run  print every step and call nothing: no gh, no openssl, no curl, no key.
#   --repo     the repository; default: the one `gh repo view` reports for this checkout.
#   --slot     which compiled slot the public key goes in (default: current). A rotation sets `next` first, ships it,
#              then swaps (docs/model-catalog.md § Rotating the key).
#   --force    replace a signing key that is already set. Without it the script stops, because every daemon trusts the
#              compiled public key and refuses a feed signed by any other.
#
# What it does (workflows: .github/workflows/model-feed-key.yaml and model-feed.yaml):
#   1. Makes the two environments the feed owns, `model-feed` and `model-feed-clock`, each admitting `rebuild/5.0-after` and
#      NOTHING ELSE; the clock one with a 60-minute wait timer. It sets RULES only, never a secret, and it never touches
#      `pwa-deploy-try` (the Cloudflare Pages token the feed reuses) or any other environment.
#   2. Checks that the model-feed ENVIRONMENT's own secrets public key is the one pinned in model-feed-key.yaml
#      (a freshly made environment has a new key: the first run stops here and one reviewed PR pins it).
#   3. Makes a one-time RSA transport key here and dispatches the `seal` job, which makes the Ed25519 key IN CI, seals it to
#      GitHub's key, wraps that for the transport certificate, and publishes the PUBLIC key as an ATTESTED artifact.
#   4. Unwraps the blob (which only GitHub can open) and stores it as MODEL_FEED_SIGNING_KEY through stdin.
#   5. THE PUBLIC KEY COMES ONLY FROM THE ATTESTED ARTIFACT. This script verifies its attestation and reads the key from that
#      file; nobody types or pastes it. That closes substitution: storing a key made elsewhere and naming ITS public half.
#   6. Dispatches `verify`: a CI job in the `model-feed` environment signs a fixed challenge with the stored key and checks it
#      against the attested public key, RED if it does not verify.
#   7. Opens the key pull request as a DRAFT (the one FEED_KEYS line), then dispatches `verify` again with its number: that CI
#      job checks the pull request changes only that line, to that key, posts the commit status `model-feed-key/verified`
#      and only then marks the pull request ready for review.
#   8. Starts the first publish when no feed is live; the first publish creates the Pages project and starts the clock.
#
# It reads no credential file. `gh` finds its own login; this script never opens it.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

dry_run=0
force=0
slot="current"
repo="${GH_REPO:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
  --dry-run) dry_run=1 && shift ;;
  --force) force=1 && shift ;;
  --slot)
    [[ $# -ge 2 && ($2 == current || $2 == next) ]] || { echo "❌ --slot is current or next" >&2 && exit 64; }
    slot="$2" && shift 2
    ;;
  --repo)
    [[ $# -ge 2 ]] || { echo "❌ --repo needs a value (owner/name)" >&2 && exit 64; }
    repo="$2" && shift 2
    ;;
  *) echo "❌ usage: bootstrap-model-feed.sh [--dry-run] [--repo <owner/name>] [--slot current|next] [--force]" >&2 && exit 64 ;;
  esac
done

# The branch the feed runs from. scripts/validate/release-guards.sh holds the workflows to the same one, and
# packages/plugins/feed/tests/unit/bootstrap-script.test.ts holds this line to the workflow's push branch.
feed_branch="rebuild/5.0-after"
workflow="model-feed.yaml"
key_workflow="model-feed-key.yaml"
key_workflow_file=".github/workflows/${key_workflow}"
feed_origin="https://ferretry-feed.pages.dev"
rules_file="packages/plugins/feed/contract/rules.ts"
signing_env="model-feed"
clock_env="model-feed-clock"
clock_minutes=60
key_secret="MODEL_FEED_SIGNING_KEY"
poll_seconds="${FEED_BOOTSTRAP_POLL_SECONDS:-2}"

die() {
  echo "❌ $*" >&2
  exit 1
}
say() { echo "⚙️  $*"; }

# THE ONLY ENVIRONMENTS THIS SCRIPT MAY WRITE. `pwa-deploy-try` (the Pages token) and every other one are not its to touch.
environments=("${signing_env}" "${clock_env}")
for environment in "${environments[@]}"; do
  [[ ${environment} == model-feed || ${environment} == model-feed-clock ]] || die "refusing to touch the environment '${environment}'"
done
[[ ${#environments[@]} -eq 2 ]] || die "this script makes exactly two environments"

# ─── the repository ────────────────────────────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  repo="${repo:-<owner/name from gh repo view>}"
  echo "📝 dry run: nothing below is executed"
else
  for tool in gh openssl jq curl sed; do
    command -v "${tool}" >/dev/null || die "${tool} is not installed"
  done
  gh auth status >/dev/null 2>&1 || die "gh is not signed in: run 'gh auth login' first"
  repo="${repo:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
fi
echo "📝 repository: ${repo}; the feed runs from ${feed_branch}"

# ─── 1. the two environments, restricted to the feed's branch before anything can run ───────────
for environment in "${environments[@]}"; do
  policy='{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  [[ ${environment} != "${clock_env}" ]] ||
    policy="{\"wait_timer\":${clock_minutes},\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}"
  say "environment ${environment}: deployment branches limited to ${feed_branch}"
  [[ ${environment} != "${clock_env}" ]] || echo "   and a ${clock_minutes}-minute wait timer: the hourly clock"
  if [[ ${dry_run} -eq 1 ]]; then
    echo "   [dry-run] gh api --method PUT repos/${repo}/environments/${environment} --input - <<< '${policy}'"
    echo "   [dry-run] gh api repos/${repo}/environments/${environment}/deployment-branch-policies  (delete any rule but ${feed_branch}, add it if absent)"
    continue
  fi
  gh api --method PUT "repos/${repo}/environments/${environment}" --input - <<<"${policy}" >/dev/null
  policies="$(gh api "repos/${repo}/environments/${environment}/deployment-branch-policies" --jq '.branch_policies[] | "\(.id)\t\(.name)"')"
  present=0
  while IFS=$'\t' read -r id name; do
    [[ -n ${id} ]] || continue
    if [[ ${name} == "${feed_branch}" ]]; then
      present=1
    else
      echo "🔁 removing the rule for '${name}' from ${environment}"
      gh api --method DELETE "repos/${repo}/environments/${environment}/deployment-branch-policies/${id}" >/dev/null
    fi
  done <<<"${policies}"
  if [[ ${present} -eq 0 ]]; then
    echo "➕ adding the rule for '${feed_branch}' to ${environment}"
    gh api --method POST "repos/${repo}/environments/${environment}/deployment-branch-policies" \
      --input - <<<"{\"name\":\"${feed_branch}\",\"type\":\"branch\"}" >/dev/null
  fi
  echo "✅ ${environment}: only ${feed_branch} may use it"
done

# ─── 2. GitHub's secrets public key is still the one pinned in the reviewed workflow ────────────
say "check that the environment's secrets public key equals the key_id and key pinned in ${key_workflow_file}"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] gh api repos/${repo}/environments/${signing_env}/secrets/public-key  (key_id and key must equal the pin)"
else
  pin_id="$(sed -n "s/^  GITHUB_SECRETS_KEY_ID: '\([0-9]*\)'.*\$/\1/p" "${key_workflow_file}")"
  pin_key="$(sed -n 's|^  GITHUB_SECRETS_PUBLIC_KEY: \([A-Za-z0-9+/]*=*\).*$|\1|p' "${key_workflow_file}")"
  [[ -n ${pin_id} && -n ${pin_key} ]] || die "could not read the pinned GitHub key from ${key_workflow_file}"
  live="$(gh api "repos/${repo}/environments/${signing_env}/secrets/public-key" --jq '[.key_id, .key] | @tsv')"
  if [[ ${live} != "${pin_id}"$'\t'"${pin_key}" ]]; then
    {
      echo "❌ the pinned GitHub secrets key does not match the live one. The pin in ${key_workflow} must be the key of the"
      echo "   ${signing_env} ENVIRONMENT itself (not the repository's, not another environment's). A freshly made environment gets"
      echo "   a new key of its own, and GitHub rotating it changes it too. The pin must come through a reviewed pull request: this"
      echo "   script never updates it."
      echo "   pinned: key_id ${pin_id}  key ${pin_key}"
      echo "   live:   key_id ${live%%$'\t'*}  key ${live#*$'\t'}"
      echo "   a reviewer checks the new pin with (a public key, no secret):"
      echo "     gh api repos/${repo}/environments/${signing_env}/secrets/public-key"
    } >&2
    die "the pin in ${key_workflow} is not the ${signing_env} environment's current secrets key; pin it in a reviewed PR"
  fi
  echo "✅ the pinned GitHub key is current"
fi

# ─── a key that is already set is never replaced without --force ────────────────────────────────
say "stop if ${key_secret} already exists in ${signing_env} (unless --force)"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] gh secret list --env ${signing_env} --repo ${repo}"
else
  existing="$(gh secret list --env "${signing_env}" --repo "${repo}" --json name --jq '.[].name')"
  if grep -qx "${key_secret}" <<<"${existing}" && [[ ${force} -eq 0 ]]; then
    die "${key_secret} is already set in ${signing_env}; every daemon trusts the compiled public key, so replacing it strands the feed. Re-run with --force to replace it (docs/model-catalog.md § Rotating the key)."
  fi
fi

# ─── helpers: dispatch a workflow, find its run, watch it ───────────────────────────────────────
last_run_id=""
last_run_url=""
last_run_ok=0
dispatch() {
  local wf="$1"
  shift
  local since id=""
  since="$(date -u +%s)"
  gh workflow run "${wf}" --repo "${repo}" --ref "${feed_branch}" "$@"
  for _ in $(seq 1 45); do
    id="$(gh run list --repo "${repo}" --workflow "${wf}" --event workflow_dispatch --branch "${feed_branch}" --limit 10 \
      --json databaseId,createdAt \
      --jq "[.[] | select((.createdAt | fromdateiso8601) >= ${since} - 5)] | sort_by(.databaseId) | last | .databaseId // empty")"
    [[ -n ${id} ]] && break
    sleep "${poll_seconds}"
  done
  [[ -n ${id} ]] || die "could not find the run that ${wf} started"
  last_run_id="${id}"
  last_run_url="https://github.com/${repo}/actions/runs/${id}"
  echo "▶️  ${wf}: ${last_run_url}"
  if gh run watch "${id}" --repo "${repo}" --exit-status >/dev/null; then last_run_ok=1; else last_run_ok=0; fi
}

# ─── 3. the transport key, then the seal run ────────────────────────────────────────────────────
say "a one-time RSA transport key in a 0700 temp directory (shredded by a trap on every exit)"
say "dispatch ${key_workflow} mode=seal with the transport CERTIFICATE (public); the Ed25519 key is made in CI and never leaves it unsealed"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] openssl req -x509 -newkey rsa:3072 -nodes -keyout t.key -out t.crt -days 1 -subj /CN=model-feed-transport"
  echo "   [dry-run] gh workflow run ${key_workflow} --repo ${repo} --ref ${feed_branch} -f mode=seal -f transport_cert=<base64 of t.crt>"
  echo "   [dry-run] find the run (the newest workflow_dispatch run of ${key_workflow} created after the dispatch), gh run watch --exit-status"
  echo "   [dry-run] read exactly one FEED_KEY_PUBLIC, FEED_KEY_WRAPPED and FEED_KEY_ID line from gh run view --log"
else
  work_dir="$(mktemp -d)"
  trap 'shred -u "${work_dir}"/* 2>/dev/null || true; rm -rf "${work_dir}"' EXIT
  chmod 700 "${work_dir}"
  (
    umask 077
    openssl req -x509 -newkey rsa:3072 -nodes -keyout "${work_dir}/t.key" -out "${work_dir}/t.crt" -days 1 \
      -subj /CN=model-feed-transport 2>/dev/null
  )
  cert_b64="$(openssl base64 -A <"${work_dir}/t.crt")"
  dispatch "${key_workflow}" -f mode=seal -f transport_cert="${cert_b64}"
  [[ ${last_run_ok} -eq 1 ]] || die "the seal run failed: ${last_run_url}"
  seal_run_id="${last_run_id}"
  seal_run_url="${last_run_url}"
  log="$(gh run view "${seal_run_id}" --repo "${repo}" --log)"
  marker() {
    local found
    found="$(grep -oE "$1=[A-Za-z0-9+/_=-]+" <<<"${log}" | sort -u || true)"
    [[ $(grep -c . <<<"${found}") -eq 1 ]] || die "expected exactly one $1 line in the seal run's log: ${seal_run_url}"
    printf '%s' "${found#"$1="}"
  }
  log_public="$(marker FEED_KEY_PUBLIC)"
  wrapped="$(marker FEED_KEY_WRAPPED)"
  sealed_key_id="$(marker FEED_KEY_ID)"
  [[ ${sealed_key_id} == "${pin_id}" ]] || die "the key was sealed to GitHub key ${sealed_key_id}, not the pinned ${pin_id}"
fi

# ─── 4. THE PUBLIC KEY: only from the keygen job's attested artifact ────────────────────────────
say "download the artifact model-feed-key-public from the seal run and verify its attestation (workflow ${key_workflow} on ${feed_branch})"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] gh run download <seal run> --name model-feed-key-public --dir <temp>"
  echo "   [dry-run] gh attestation verify <temp>/public-key.txt --repo ${repo} --signer-workflow ${repo}/${key_workflow_file} --source-ref refs/heads/${feed_branch}"
  echo "   [dry-run] the public key is READ from that file, never typed, never taken from an argument; it must equal the log's FEED_KEY_PUBLIC"
  public_key="<the public key from the attested artifact>"
else
  mkdir -p "${work_dir}/public"
  gh run download "${seal_run_id}" --repo "${repo}" --name model-feed-key-public --dir "${work_dir}/public"
  gh attestation verify "${work_dir}/public/public-key.txt" --repo "${repo}" \
    --signer-workflow "${repo}/${key_workflow_file}" --source-ref "refs/heads/${feed_branch}" >/dev/null ||
    die "the public key file has no attestation from ${key_workflow} on ${feed_branch}; refusing to use it"
  public_key="$(tr -d '\n' <"${work_dir}/public/public-key.txt")"
  [[ ${public_key} =~ ^[A-Za-z0-9_-]{40,64}$ ]] || die "the attested file does not hold a base64url public key"
  [[ ${public_key} == "${log_public}" ]] || die "the attested public key differs from the one in the seal run's log"
  echo "✅ the public key is the keygen job's own, attested: ${public_key}"
fi

# ─── 5. unwrap and store ────────────────────────────────────────────────────────────────────────
say "unwrap with the transport key (this gives a blob only GitHub can open), then store it as ${key_secret} in ${signing_env} through stdin"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] openssl base64 -d | openssl cms -decrypt -inform DER -inkey t.key -recip t.crt  (validated as base64)"
  echo "   [dry-run] jq -n --rawfile v <blob> --arg id <key id> '{encrypted_value: \$v, key_id: \$id}' | gh api --method PUT repos/${repo}/environments/${signing_env}/secrets/${key_secret} --input -"
  echo "   [dry-run] the transport key is shredded"
else
  printf '%s' "${wrapped}" | openssl base64 -d -A |
    openssl cms -decrypt -inform DER -inkey "${work_dir}/t.key" -recip "${work_dir}/t.crt" >"${work_dir}/inner.b64"
  grep -Eqx '[A-Za-z0-9+/]+={0,2}' "${work_dir}/inner.b64" || die "the unwrapped value is not a base64 sealed box"
  jq -n --rawfile v "${work_dir}/inner.b64" --arg id "${sealed_key_id}" '{encrypted_value: ($v | rtrimstr("\n")), key_id: $id}' |
    gh api --method PUT "repos/${repo}/environments/${signing_env}/secrets/${key_secret}" --input - >/dev/null
  shred -u "${work_dir}/t.key" "${work_dir}/inner.b64" 2>/dev/null || rm -f "${work_dir}/t.key" "${work_dir}/inner.b64"
  echo "✅ ${key_secret} is stored (sealed to GitHub's key); the transport key is gone"
  echo "📝 the feed's PUBLIC key (also printed at the end): ${public_key}"
fi

# ─── 6. verify: the stored key signs a fixed challenge, checked against the attested public key ─
say "dispatch ${key_workflow} mode=verify key_run_id=<seal run>: a CI job in ${signing_env} signs a fixed challenge with the stored key and verifies it against the attested public key"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] gh workflow run ${key_workflow} --repo ${repo} --ref ${feed_branch} -f mode=verify -f key_run_id=<seal run id>"
  echo "   [dry-run] gh run watch --exit-status, and require exactly FEED_KEY_MATCH=yes in the log"
else
  dispatch "${key_workflow}" -f mode=verify -f key_run_id="${seal_run_id}"
  [[ ${last_run_ok} -eq 1 ]] || die "the stored key does NOT verify against the attested public key: ${last_run_url}"
  verify_log="$(gh run view "${last_run_id}" --repo "${repo}" --log)"
  [[ $(grep -c 'FEED_KEY_MATCH=yes' <<<"${verify_log}") -ge 1 && $(grep -c 'FEED_KEY_MATCH=no' <<<"${verify_log}") -eq 0 ]] ||
    die "the verify run did not report FEED_KEY_MATCH=yes: ${last_run_url}"
  verify_run_url="${last_run_url}"
  echo "✅ the stored key matches the attested public key (${verify_run_url})"
fi

# ─── 7. the key pull request, as a draft the verify job releases ────────────────────────────────
pr_title="feat(feed): compile in the model-feed public key (${slot})"
say "a branch off ${feed_branch} whose one commit sets FEED_KEYS.${slot} in ${rules_file} (the attested key), made through the GitHub API"
say "gh pr create --repo ${repo} --base ${feed_branch} --draft --title '${pr_title}'"
say "dispatch ${key_workflow} mode=verify with pr=<number>: that job checks the one changed line, posts the status model-feed-key/verified and marks the pull request ready"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] the pull request body names the seal run and the verify run; nothing in it is typed by hand"
else
  pr_branch="feed/model-feed-key-${slot}-$(date -u +%Y%m%d%H%M%S)"
  pr_body="Compiles the model feed's public key into FEED_KEYS.${slot}. Only the public half.

- The key was generated in CI run ${seal_run_url} and its public half is the attested artifact of that run; this pull request's line was read from it by scripts/local/bootstrap-model-feed.sh, never typed.
- The stored key was verified by run ${verify_run_url}: it signs a fixed challenge that the attested public key verifies.
- This pull request is a DRAFT until the verify job has checked that it changes exactly this one line to exactly that key and has posted the status \`model-feed-key/verified\`. Do not merge it without that status."
  base_sha="$(gh api "repos/${repo}/git/ref/heads/${feed_branch}" --jq .object.sha)"
  gh api --method POST "repos/${repo}/git/refs" -f ref="refs/heads/${pr_branch}" -f sha="${base_sha}" >/dev/null
  file_sha="$(gh api "repos/${repo}/contents/${rules_file}?ref=${pr_branch}" --jq .sha)"
  before="$(gh api -H 'Accept: application/vnd.github.raw' "repos/${repo}/contents/${rules_file}?ref=${pr_branch}")"
  after="$(awk -v slot="${slot}" -v key="${public_key}" '
    /^export const FEED_KEYS/ { inside = 1 }
    inside && index($0, "  " slot ": '\''") == 1 { $0 = "  " slot ": '\''" key "'\''," }
    inside && /^};/ { inside = 0 }
    { print }' <<<"${before}")"
  grep -qF "${slot}: '${public_key}'" <<<"${after}" || die "could not place the key in ${rules_file}"
  gh api --method PUT "repos/${repo}/contents/${rules_file}" -f branch="${pr_branch}" -f sha="${file_sha}" \
    -f message="${pr_title}" -f content="$(printf '%s\n' "${after}" | openssl base64 -A)" >/dev/null
  pr_url="$(gh pr create --repo "${repo}" --base "${feed_branch}" --head "${pr_branch}" --draft --title "${pr_title}" --body "${pr_body}")"
  pr_number="${pr_url##*/}"
  echo "✅ the key pull request (draft): ${pr_url}"
  dispatch "${key_workflow}" -f mode=verify -f key_run_id="${seal_run_id}" -f pr="${pr_number}"
  [[ ${last_run_ok} -eq 1 ]] || die "the key pull request did not pass its check: ${last_run_url}"
  echo "✅ the key pull request is verified and ready: ${last_run_url}"
fi

# ─── 8. the first publish, which creates the Pages project and starts the hourly clock ──────────
first_publish=(-f first_publish=true)
say "if no feed is live at ${feed_origin}: gh workflow run ${workflow} --repo ${repo} --ref ${feed_branch} ${first_publish[*]}"
if [[ ${dry_run} -eq 1 ]]; then
  echo "   [dry-run] on a failure in 'Ensure the Pages project exists' it prints the one owner fallback (create the Pages project ferretry-feed) and stops non-zero"
else
  live_status="$(curl --silent --max-time 30 --output /dev/null --write-out '%{http_code}' "${feed_origin}/feed.json" || echo unreachable)"
  if [[ ${live_status} == 200 ]]; then
    echo "ℹ️  a feed is already live; its clock keeps it current (no first publish needed)"
  else
    dispatch "${workflow}" "${first_publish[@]}"
    if [[ ${last_run_ok} -eq 1 ]]; then
      echo "✅ the first publish succeeded; it started the hourly clock: ${last_run_url}"
    else
      if gh run view "${last_run_id}" --repo "${repo}" --log-failed 2>/dev/null | grep -q 'could not create the Pages project'; then
        echo "⚠️  the try token may not create Pages projects. ONE owner step: create a Pages project named ferretry-feed" >&2
        echo "   (dash › Workers & Pages › Create › Pages › Upload assets), then run: gh workflow run ${workflow} --repo ${repo} --ref ${feed_branch} -f first_publish=true" >&2
      fi
      die "the first publish failed: ${last_run_url}"
    fi
  fi
fi

# ─── the public key and what is left ────────────────────────────────────────────────────────────
echo "📝 the feed's PUBLIC key: ${public_key}"
if [[ ${dry_run} -eq 1 ]]; then
  echo "📝 the key pull request, the seal run and the verify run are printed here"
else
  echo "📝 the key pull request: ${pr_url}"
  echo "📝 seal run: ${seal_run_url}; verify run: ${verify_run_url}"
fi
echo "📝 NO OWNER STEP. Left: merge the key pull request once it shows the status model-feed-key/verified."
