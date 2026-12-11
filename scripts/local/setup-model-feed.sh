#!/usr/bin/env bash
set -euo pipefail

# OWNER-RUN, ONCE, BEFORE THE FIRST `model-feed.yaml` RUN: prepares the GitHub side of the signed model feed
# (https://ferretry-feed.pages.dev). The owner runs it; an agent never does, because the private key must never pass
# through an agent (docs/model-catalog.md § Set up the key).
#
#   scripts/local/setup-model-feed.sh [--dry-run] [--repo <owner/name>] [--slot current|next] [--force]
#
#   --dry-run  print every step and call nothing: no gh, no openssl, no key, no prompt.
#   --repo     the repository; default: the one `gh repo view` reports for this checkout.
#   --slot     which compiled slot the printed public key belongs in (default: current). A rotation sets `next`
#              first, ships it, then swaps (docs/model-catalog.md § Rotating the key).
#   --force    replace a signing key that is already set. Without it the script stops, because every daemon trusts the
#              compiled public key and refuses a feed signed by any other.
#
# WHAT IT DOES (workflow: .github/workflows/model-feed.yaml)
#   1. Asks, with hidden prompts and BEFORE anything is created, for the feed's own Cloudflare Pages credentials
#      (CLOUDFLARE_MODEL_FEED_API_TOKEN, CLOUDFLARE_MODEL_FEED_ACCOUNT_ID). There is no fallback to a repository-level
#      token: make a token with ONLY "Account > Cloudflare Pages > Edit", limited to the one account.
#   2. Creates two GitHub environments, each restricted to the repository's DEFAULT BRANCH and nothing else:
#      `model-feed` (the signing key) and `model-feed-deploy` (the Cloudflare credentials), so the job that signs never
#      holds the Cloudflare token and the job that deploys never holds the key.
#   3. Generates the Ed25519 key pair inside a 0700 temp directory and sets the PRIVATE half as the environment secret
#      MODEL_FEED_SIGNING_KEY through stdin. It never touches a file outside that directory, which is shredded and
#      removed on every exit, and it is never printed.
#   4. Sets the Cloudflare secrets, then the repository variable MODEL_FEED_ENABLED=true, which switches the hourly
#      schedule on (until then the schedule does nothing).
#   5. Prints ONLY the PUBLIC half, and the one next step: put it in the compiled key list in a one-line PR.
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

signing_env="model-feed"
deploy_env="model-feed-deploy"
key_secret="MODEL_FEED_SIGNING_KEY"
policy='{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'

# ─── the repository and its default branch ─────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  repo="${repo:-<owner/name from gh repo view>}"
  branch="<the default branch>"
  echo "📝 dry run: nothing below is executed"
else
  command -v gh >/dev/null || { echo "❌ gh is not installed" >&2 && exit 1; }
  command -v openssl >/dev/null || { echo "❌ openssl is not installed" >&2 && exit 1; }
  repo="${repo:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
  branch="$(gh repo view "${repo}" --json defaultBranchRef --jq .defaultBranchRef.name)"
  [[ -n ${branch} ]] || { echo "❌ could not read the default branch of ${repo}" >&2 && exit 1; }
fi
echo "📝 repository: ${repo} (default branch: ${branch})"

# ─── 0. everything that can fail on the person comes BEFORE anything is created, set or generated ──
# The terminal check and both Cloudflare prompts first, so a blank answer, Ctrl-C or no terminal leaves GitHub as it was
# (no signing key set whose public half was never printed). The values live only in two variables, never in argv.
cf_secrets=(CLOUDFLARE_MODEL_FEED_API_TOKEN CLOUDFLARE_MODEL_FEED_ACCOUNT_ID)
cf_token=""
cf_account=""
if [[ ${dry_run} -eq 1 ]]; then
  for secret in "${cf_secrets[@]}"; do
    echo "⚙️  [dry-run] would REQUIRE, with a hidden prompt and BEFORE any key is made, ${secret} (a blank answer or no terminal stops here)"
  done
else
  set +x # a traced run would print the values below
  if [[ ! -t 0 ]]; then
    echo "❌ no terminal for the Cloudflare prompts, and there is no fallback to a repository secret; run this script in a terminal" >&2
    exit 1
  fi
  read -r -s -p "Paste CLOUDFLARE_MODEL_FEED_API_TOKEN for ${deploy_env} (hidden; required; a Pages-only token): " cf_token
  echo
  [[ -n ${cf_token} ]] || { echo "❌ CLOUDFLARE_MODEL_FEED_API_TOKEN is required: the deploy never falls back to a repository-level Cloudflare token" >&2 && exit 1; }
  read -r -s -p "Paste CLOUDFLARE_MODEL_FEED_ACCOUNT_ID for ${deploy_env} (hidden; required): " cf_account
  echo
  [[ -n ${cf_account} ]] || { echo "❌ CLOUDFLARE_MODEL_FEED_ACCOUNT_ID is required" >&2 && exit 1; }
fi

# ─── 1. the environments, restricted to the default branch before anything can run ─────────────
for environment in "${signing_env}" "${deploy_env}"; do
  echo "⚙️  environment ${environment}: deployment branches limited to ${branch}"
  if [[ ${dry_run} -eq 1 ]]; then
    echo "   [dry-run] gh api --method PUT repos/${repo}/environments/${environment} --input - <<< '${policy}'"
    echo "   [dry-run] gh api repos/${repo}/environments/${environment}/deployment-branch-policies  (delete any rule but ${branch}, add it if absent)"
    continue
  fi
  gh api --method PUT "repos/${repo}/environments/${environment}" --input - <<<"${policy}" >/dev/null
  policies="$(gh api "repos/${repo}/environments/${environment}/deployment-branch-policies" --jq '.branch_policies[] | "\(.id)\t\(.name)"')"
  present=0
  while IFS=$'\t' read -r id name; do
    [[ -n ${id} ]] || continue
    if [[ ${name} == "${branch}" ]]; then
      present=1
    else
      echo "🔁 removing the rule for '${name}' from ${environment}"
      gh api --method DELETE "repos/${repo}/environments/${environment}/deployment-branch-policies/${id}" >/dev/null
    fi
  done <<<"${policies}"
  if [[ ${present} -eq 0 ]]; then
    echo "➕ adding the rule for '${branch}' to ${environment}"
    gh api --method POST "repos/${repo}/environments/${environment}/deployment-branch-policies" \
      --input - <<<"{\"name\":\"${branch}\",\"type\":\"branch\"}" >/dev/null
  fi
  echo "✅ ${environment}: only ${branch} may deploy to it"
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
  for secret in "${cf_secrets[@]}"; do
    echo "⚙️  [dry-run] would set ${secret} in ${deploy_env} through stdin: printf '%s' <value> | gh secret set ${secret} --env ${deploy_env}"
  done
  echo "⚙️  [dry-run] gh variable set MODEL_FEED_ENABLED --body true --repo ${repo}"
else
  # `printf` is a shell builtin, so no process's arguments carry a value.
  printf '%s' "${cf_token}" | gh secret set CLOUDFLARE_MODEL_FEED_API_TOKEN --env "${deploy_env}" --repo "${repo}"
  echo "✅ CLOUDFLARE_MODEL_FEED_API_TOKEN set in ${deploy_env}"
  printf '%s' "${cf_account}" | gh secret set CLOUDFLARE_MODEL_FEED_ACCOUNT_ID --env "${deploy_env}" --repo "${repo}"
  echo "✅ CLOUDFLARE_MODEL_FEED_ACCOUNT_ID set in ${deploy_env}"
  unset cf_token cf_account
  gh variable set MODEL_FEED_ENABLED --body true --repo "${repo}"
  echo "✅ MODEL_FEED_ENABLED=true: the hourly schedule is on"
fi

# ─── 4. the public key and the next step ───────────────────────────────────────────────────────
echo "📝 the feed's PUBLIC key: ${public_key}"
echo "📝 NEXT STEP, one line: in packages/plugins/feed/contract/rules.ts set FEED_KEYS.${slot} to '${public_key}', open a PR, and merge it."
echo "   Then run Actions › Model feed by hand with 'first_publish' ticked; after that the hourly schedule keeps it current."
