#!/usr/bin/env bash
set -euo pipefail

# OWNER-RUN, ONCE: sets up the signed model feed (https://ferretry-feed.pages.dev) end to end. The owner runs it; an
# agent never does, because the private key must never pass through an agent (docs/model-catalog.md § Set up the key).
#
#   scripts/local/setup-model-feed.sh [--dry-run] [--repo <owner/name>] [--slot current|next] [--force]
#
#   --dry-run  print every step and call nothing: no gh, no openssl, no curl, no key, no prompt.
#   --repo     the repository; default: the one `gh repo view` reports for this checkout.
#   --slot     which compiled slot the public key goes in (default: current). A rotation sets `next` first, ships it,
#              then swaps (docs/model-catalog.md § Rotating the key).
#   --force    replace a signing key that is already set. Without it the script stops, because every daemon trusts the
#              compiled public key and refuses a feed signed by any other.
#
# THE OWNER'S PART IS ONE PASTE: a Cloudflare API token with ONLY "Account > Cloudflare Pages > Edit" on the one account.
# Everything else is done here (workflow: .github/workflows/model-feed.yaml):
#   0. Asks for that token with a hidden prompt, BEFORE anything is created, and finds the account id from the token
#      itself (it asks for the id only when the token reaches no account or several).
#   1. Creates three GitHub environments, each admitting `rebuild/5.0-after` and NOTHING ELSE, the branch the feed runs
#      from (a schedule fires only from the default branch, so the workflow keeps its own clock):
#      `model-feed` (the signing key), `model-feed-deploy` (the Cloudflare token) and `model-feed-clock` (no secret; a
#      60-minute wait timer that is the hourly clock).
#   2. Generates the Ed25519 key pair inside a 0700 temp directory and sets the PRIVATE half as the environment secret
#      MODEL_FEED_SIGNING_KEY through stdin. It never touches a file outside that directory, which is shredded and removed
#      on every exit, and it is never printed.
#   3. Sets the Cloudflare token and account id in `model-feed-deploy` through stdin.
#   4. Dispatches the first publish, which creates the Pages project and starts the hourly clock. Until a feed is live
#      nothing runs by itself, so there is no row of red runs in between.
#   5. Opens the one-line pull request that compiles the PUBLIC half into packages/plugins/feed/contract/rules.ts. The
#      owner merges it; that is the only step left.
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
  *) echo "❌ usage: setup-model-feed.sh [--dry-run] [--repo <owner/name>] [--slot current|next] [--force]" >&2 && exit 64 ;;
  esac
done

# The branch the feed runs from. scripts/validate/release-guards.sh holds the workflow to the same one, and
# packages/plugins/feed/tests/unit/setup-script.test.ts holds this line to the workflow's push branch.
feed_branch="rebuild/5.0-after"
workflow="model-feed.yaml"
feed_origin="https://ferretry-feed.pages.dev"
rules_file="packages/plugins/feed/contract/rules.ts"
signing_env="model-feed"
deploy_env="model-feed-deploy"
clock_env="model-feed-clock"
clock_minutes=60
key_secret="MODEL_FEED_SIGNING_KEY"

# ─── the repository ────────────────────────────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  repo="${repo:-<owner/name from gh repo view>}"
  echo "📝 dry run: nothing below is executed"
else
  for tool in gh openssl curl jq; do
    command -v "${tool}" >/dev/null || { echo "❌ ${tool} is not installed" >&2 && exit 1; }
  done
  gh auth status >/dev/null 2>&1 || { echo "❌ gh is not signed in: run 'gh auth login' first" >&2 && exit 1; }
  repo="${repo:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
fi
echo "📝 repository: ${repo}; the feed runs from ${feed_branch}"

# ─── 0. everything that can fail on the person comes BEFORE anything is created, set or generated ──
# A blank answer, Ctrl-C or no terminal leaves GitHub as it was. The values live only in two variables, never in argv.
cf_token=""
cf_account=""
if [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] would REQUIRE, with a hidden prompt and BEFORE any key is made, CLOUDFLARE_MODEL_FEED_API_TOKEN (a blank answer or no terminal stops here)"
  echo "⚙️  [dry-run] would find the account id from the token (GET /client/v4/accounts, the token on stdin), and ask for it only if the token reaches no account or several"
else
  set +x # a traced run would print the values below
  if [[ ! -t 0 ]]; then
    echo "❌ no terminal for the Cloudflare prompt, and there is no fallback to a repository secret; run this script in a terminal" >&2
    exit 1
  fi
  read -r -s -p "Paste a Cloudflare API token with ONLY 'Account > Cloudflare Pages > Edit' (hidden): " cf_token
  echo
  [[ -n ${cf_token} ]] || { echo "❌ the token is required: the deploy never falls back to a repository-level Cloudflare token" >&2 && exit 1; }
  # The token goes to curl as a header read from STDIN (`-H @-`), so no process's arguments carry it.
  accounts="$(printf 'Authorization: Bearer %s\n' "${cf_token}" |
    curl --silent --show-error --max-time 30 -H @- "https://api.cloudflare.com/client/v4/accounts?per_page=50")" || accounts=""
  ids="$(jq -r 'if .success == true then .result[].id else empty end' <<<"${accounts}" 2>/dev/null || true)"
  if [[ -n ${ids} && $(wc -l <<<"${ids}") -eq 1 ]]; then
    cf_account="${ids}"
    echo "✅ the token reaches exactly one Cloudflare account; using it"
  else
    read -r -s -p "The token reaches no account or several; paste the Cloudflare account id (hidden): " cf_account
    echo
    [[ -n ${cf_account} ]] || { echo "❌ the Cloudflare account id is required" >&2 && exit 1; }
  fi
  unset accounts ids
fi

# ─── 1. the environments, restricted to the feed's branch before anything can run ─────────────
for environment in "${signing_env}" "${deploy_env}" "${clock_env}"; do
  policy='{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
  [[ ${environment} != "${clock_env}" ]] ||
    policy="{\"wait_timer\":${clock_minutes},\"deployment_branch_policy\":{\"protected_branches\":false,\"custom_branch_policies\":true}}"
  echo "⚙️  environment ${environment}: deployment branches limited to ${feed_branch}"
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

# ─── 2. the signing key ────────────────────────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] would stop if ${key_secret} already exists in ${signing_env} (unless --force)"
  echo "⚙️  [dry-run] openssl genpkey -algorithm ed25519 into a 0600 file in a 0700 temp dir; the private key is never printed"
  echo "⚙️  [dry-run] gh secret set ${key_secret} --env ${signing_env} --repo ${repo} < <that file>"
  echo "⚙️  [dry-run] the temp dir is shredded and removed by a trap on every exit"
  public_key="<the public key is printed here>"
else
  existing="$(gh secret list --env "${signing_env}" --repo "${repo}" --json name --jq '.[].name')"
  if grep -qx "${key_secret}" <<<"${existing}" && [[ ${force} -eq 0 ]]; then
    echo "❌ ${key_secret} is already set in ${signing_env}; every daemon trusts the compiled public key, so replacing it strands the feed. Re-run with --force to replace it (docs/model-catalog.md § Rotating the key)." >&2
    exit 1
  fi
  key_dir="$(mktemp -d)"
  trap 'shred -u "${key_dir}"/* 2>/dev/null || true; rm -rf "${key_dir}"' EXIT
  chmod 700 "${key_dir}"
  key_file="${key_dir}/model-feed-signing-key.pem"
  (umask 077 && openssl genpkey -algorithm ed25519 -out "${key_file}")
  chmod 600 "${key_file}"
  echo "📤 setting ${key_secret} in ${signing_env} (through stdin)"
  gh secret set "${key_secret}" --env "${signing_env}" --repo "${repo}" <"${key_file}"
  # The public half, as the base64url SPKI DER the daemon compiles in (its keyId is that key's SHA-256).
  public_key="$(openssl pkey -in "${key_file}" -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
  shred -u "${key_file}" 2>/dev/null || rm -f "${key_file}"
  rm -rf "${key_dir}"
  echo "✅ the signing key is set; the private half is gone from this machine"
  # Printed NOW, so a later failure never leaves a key set whose public half was never shown.
  echo "📝 the feed's PUBLIC key (also printed at the end): ${public_key}"
fi

# ─── 3. the Cloudflare credentials, set from the variables read in step 0 ───────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  for secret in CLOUDFLARE_MODEL_FEED_API_TOKEN CLOUDFLARE_MODEL_FEED_ACCOUNT_ID; do
    echo "⚙️  [dry-run] would set ${secret} in ${deploy_env} through stdin: printf '%s' <value> | gh secret set ${secret} --env ${deploy_env}"
  done
else
  # `printf` is a shell builtin, so no process's arguments carry a value.
  printf '%s' "${cf_token}" | gh secret set CLOUDFLARE_MODEL_FEED_API_TOKEN --env "${deploy_env}" --repo "${repo}"
  echo "✅ CLOUDFLARE_MODEL_FEED_API_TOKEN set in ${deploy_env}"
  printf '%s' "${cf_account}" | gh secret set CLOUDFLARE_MODEL_FEED_ACCOUNT_ID --env "${deploy_env}" --repo "${repo}"
  echo "✅ CLOUDFLARE_MODEL_FEED_ACCOUNT_ID set in ${deploy_env}"
  unset cf_token cf_account
fi

# ─── 4. the first publish, which starts the hourly clock ───────────────────────────────────────
# A build with no compiled key signs with any key, so this need not wait for the pull request below; daemons take the
# feed once their build carries the public half.
first_publish=(gh workflow run "${workflow}" --repo "${repo}" --ref "${feed_branch}" -f first_publish=true)
if [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] if no feed is live at ${feed_origin}: ${first_publish[*]}"
else
  live="$(curl --silent --max-time 30 --output /dev/null --write-out '%{http_code}' "${feed_origin}/feed.json" || echo unreachable)"
  if [[ ${live} == 200 ]]; then
    echo "ℹ️  a feed is already live; its clock keeps it current (no first publish needed)"
  elif "${first_publish[@]}"; then
    echo "✅ the first publish is running; it starts the hourly clock (watch it: gh run list --repo ${repo} --workflow ${workflow})"
  else
    echo "⚠️  could not start the first publish; run it by hand: ${first_publish[*]}" >&2
  fi
fi

# ─── 5. the one-line pull request that compiles in the public half ─────────────────────────────
pr_title="feat(feed): compile in the model-feed public key (${slot})"
if [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] a branch off ${feed_branch} whose one commit sets FEED_KEYS.${slot} in ${rules_file}, made through the GitHub API"
  echo "⚙️  [dry-run] gh pr create --repo ${repo} --base ${feed_branch} --title '${pr_title}'"
else
  pr_branch="feed/model-feed-key-${slot}-$(date -u +%Y%m%d%H%M%S)"
  if base_sha="$(gh api "repos/${repo}/git/ref/heads/${feed_branch}" --jq .object.sha)" &&
    gh api --method POST "repos/${repo}/git/refs" -f ref="refs/heads/${pr_branch}" -f sha="${base_sha}" >/dev/null &&
    file_sha="$(gh api "repos/${repo}/contents/${rules_file}?ref=${pr_branch}" --jq .sha)" &&
    before="$(gh api -H 'Accept: application/vnd.github.raw' "repos/${repo}/contents/${rules_file}?ref=${pr_branch}")" &&
    after="$(awk -v slot="${slot}" -v key="${public_key}" '
      /^export const FEED_KEYS/ { inside = 1 }
      inside && index($0, "  " slot ": '\''") == 1 { $0 = "  " slot ": '\''" key "'\''," }
      inside && /^};/ { inside = 0 }
      { print }' <<<"${before}")" &&
    grep -qF "${slot}: '${public_key}'" <<<"${after}" &&
    gh api --method PUT "repos/${repo}/contents/${rules_file}" -f branch="${pr_branch}" -f sha="${file_sha}" \
      -f message="${pr_title}" -f content="$(printf '%s\n' "${after}" | openssl base64 -A)" >/dev/null &&
    pr_url="$(gh pr create --repo "${repo}" --base "${feed_branch}" --head "${pr_branch}" --title "${pr_title}" \
      --body "Compiles the model feed's public key into FEED_KEYS.${slot}, printed by scripts/local/setup-model-feed.sh. Only the public half; the private half is in the protected \`${signing_env}\` environment.")"; then
    echo "✅ the key pull request: ${pr_url}"
  else
    echo "⚠️  could not open the key pull request; do it by hand: in ${rules_file} set FEED_KEYS.${slot} to '${public_key}', and open a PR to ${feed_branch}" >&2
  fi
fi

# ─── the public key and what is left ───────────────────────────────────────────────────────────
echo "📝 the feed's PUBLIC key: ${public_key}"
echo "📝 LEFT FOR YOU, one step: merge the key pull request. The hourly clock is already running."
