#!/usr/bin/env bash
set -euo pipefail

# OWNER-RUN, ONCE, BEFORE THE FIRST `pwa-pages-try.yaml` RUN: prepares the GitHub side of the try apps, one per pull request
# (https://try-pr-<n>.ferretry-try.pages.dev). It is the reproducible version of what was first done by hand. The owner
# runs it; an agent runs it ONLY with --dry-run.
#
#   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
#     scripts/local/setup-pwa-release-try.sh [--dry-run] [--rules-only] [--repo <owner/name>] [--force]
#
#   --dry-run  print every step and call nothing: no gh, no openssl, no key, and the Cloudflare variables are not read.
#   --repo     the repository; default: the one `gh repo view` reports for this checkout.
#   --rules-only  do step 1 only: set the deployment-branch rule and stop. No key, no secret, no Cloudflare value.
#              Idempotent: safe to repeat.
#   --force    replace a signing key that is already set. Without it the script stops, because replacing the key
#              strands every installed try app until it is reinstalled (docs/pwa-release-signing.md, Try apps).
#
# WHAT IT DOES (workflow: .github/workflows/pwa-pages-try.yaml)
#   1. Creates two GitHub environments, each with a deployment-branch rule that allows `rebuild/5.0-after` and NOTHING ELSE.
#      A try deploy is started by a dispatch FROM the base branch (the workflow file and every script beside a secret come
#      from reviewed code), so no PR branch, `try/*` branch or other ref can ever enter either environment. Re-running it
#      adds or removes rules to match; it never widens them and touches no secret (`--rules-only` stops after this step):
#      `pwa-release-try` (the signing key) and `pwa-deploy-try` (the Cloudflare credentials). They are two environments so
#      the job that signs never holds the Cloudflare token and the job that deploys never holds the key.
#   2. Generates an Ed25519 key in a 0600 file inside a 0700 temp directory and sets it as the environment secret
#      PWA_RELEASE_SIGNING_KEY, through STDIN. The private key is never printed, logged, put in an argument or an
#      environment variable, and the temp directory is removed on every exit. It stops FIRST, before generating anything,
#      if that secret already exists, unless --force.
#   3. Sets the Cloudflare API token and account id for the `ferretry-try` Pages project in `pwa-deploy-try`, as
#      CLOUDFLARE_PAGES_TRY_API_TOKEN and CLOUDFLARE_PAGES_TRY_ACCOUNT_ID (names no repository-level secret has, so the
#      deploy can never run holding production's token). They are READ FROM THE ENVIRONMENT VARIABLES CLOUDFLARE_API_TOKEN
#      and CLOUDFLARE_ACCOUNT_ID of this script's own process and handed to `gh` through stdin: never an argument, never
#      echoed, never logged. A missing or blank variable stops the script before anything is created. No file is read.
#      The token is the one that already reaches every Pages project in that Cloudflare account; a try deploy in the same
#      account adds no new exposure (docs/pwa-release-signing.md, Try apps), and a separate account stays the later hard wall.
#   4. Prints the PUBLIC key and the one next step: commit it as packages/app/release-signing-key.try.pub on
#      rebuild/5.0-after (the try build refuses without it, so a try app cannot ship unsigned or under the wrong key).
#
# It reads no credential file. `gh` finds its own login; this script never opens it.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

dry_run=0
force=0
rules_only=0
repo="${GH_REPO:-}"
while [[ $# -gt 0 ]]; do
  case "$1" in
  --dry-run) dry_run=1 && shift ;;
  --force) force=1 && shift ;;
  --rules-only) rules_only=1 && shift ;;
  --repo)
    [[ $# -ge 2 ]] || { echo "❌ --repo needs a value (owner/name)" >&2 && exit 64; }
    repo="$2" && shift 2
    ;;
  *) echo "❌ usage: setup-pwa-release-try.sh [--dry-run] [--rules-only] [--repo <owner/name>] [--force]" >&2 && exit 64 ;;
  esac
done

branches=(rebuild/5.0-after)
signing_env="pwa-release-try"
deploy_env="pwa-deploy-try"
key_secret="PWA_RELEASE_SIGNING_KEY"
token_secret="CLOUDFLARE_PAGES_TRY_API_TOKEN"
account_secret="CLOUDFLARE_PAGES_TRY_ACCOUNT_ID"
policy='{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'

# ─── the repository ────────────────────────────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  repo="${repo:-<owner/name from gh repo view>}"
  echo "📝 dry run: nothing below is executed"
else
  command -v gh >/dev/null || { echo "❌ gh is not installed" >&2 && exit 1; }
  command -v openssl >/dev/null || { echo "❌ openssl is not installed" >&2 && exit 1; }
  repo="${repo:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
fi
echo "📝 repository: ${repo}"

# ─── 0. everything that can fail on the person comes BEFORE anything is created, set or generated ──
# The Cloudflare variables first, so a missing one leaves GitHub as it was (no signing key set whose public half was never
# printed). The values live only in two variables of this process, never in argv, and are never echoed (no `set -x`).
cf_token=""
cf_account=""
if [[ ${rules_only} -eq 1 ]]; then
  : # --rules-only asks for nothing
elif [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] would REQUIRE the environment variables CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, BEFORE any key is made (a missing or blank one stops here); their values are never printed"
else
  set +x # a traced run would print the values below
  cf_token="${CLOUDFLARE_API_TOKEN:-}"
  cf_account="${CLOUDFLARE_ACCOUNT_ID:-}"
  [[ -n ${cf_token} ]] || { echo "❌ CLOUDFLARE_API_TOKEN is required in the environment (a token for the account that holds the ferretry-try Pages project): the deploy never falls back to a repository-level Cloudflare token" >&2 && exit 1; }
  [[ -n ${cf_account} ]] || { echo "❌ CLOUDFLARE_ACCOUNT_ID is required in the environment" >&2 && exit 1; }
fi

# ─── 1. the environments, restricted to the base ref before anything can run ────────────────────
for environment in "${signing_env}" "${deploy_env}"; do
  echo "⚙️  environment ${environment}: deployment branches limited to ${branches[*]}"
  if [[ ${dry_run} -eq 1 ]]; then
    echo "   [dry-run] gh api --method PUT repos/${repo}/environments/${environment} --input - <<< '${policy}'"
    echo "   [dry-run] gh api repos/${repo}/environments/${environment}/deployment-branch-policies  (delete any rule but ${branches[*]}, add each if absent)"
    continue
  fi
  gh api --method PUT "repos/${repo}/environments/${environment}" --input - <<<"${policy}" >/dev/null
  policies="$(gh api "repos/${repo}/environments/${environment}/deployment-branch-policies" --jq '.branch_policies[] | "\(.id)\t\(.name)"')"
  present=" "
  while IFS=$'\t' read -r id name; do
    [[ -n ${id} ]] || continue
    if [[ " ${branches[*]} " == *" ${name} "* ]]; then
      present+="${name} "
    else
      echo "🔁 removing the rule for '${name}' from ${environment}"
      gh api --method DELETE "repos/${repo}/environments/${environment}/deployment-branch-policies/${id}" >/dev/null
    fi
  done <<<"${policies}"
  for branch in "${branches[@]}"; do
    if [[ ${present} != *" ${branch} "* ]]; then
      echo "➕ adding the rule for '${branch}' to ${environment}"
      gh api --method POST "repos/${repo}/environments/${environment}/deployment-branch-policies" \
        --input - <<<"{\"name\":\"${branch}\",\"type\":\"branch\"}" >/dev/null
    fi
  done
  echo "✅ ${environment}: only ${branches[*]} may deploy to it"
done

if [[ ${rules_only} -eq 1 ]]; then
  echo "✅ --rules-only: the deployment-branch rules are set; no key, secret or Cloudflare value was touched"
  exit 0
fi

# ─── 2. the signing key ────────────────────────────────────────────────────────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  echo "⚙️  [dry-run] would stop if ${key_secret} already exists in ${signing_env} (unless --force)"
  echo "⚙️  [dry-run] openssl genpkey -algorithm ed25519 into a 0600 file in a 0700 temp dir; the private key is never printed"
  echo "⚙️  [dry-run] gh secret set ${key_secret} --env ${signing_env} --repo ${repo} < <that file>"
  echo "⚙️  [dry-run] the temp dir is removed by a trap on every exit"
  public_key="<the public key is printed here>"
else
  existing="$(gh secret list --env "${signing_env}" --repo "${repo}" --json name --jq '.[].name')"
  if grep -qx "${key_secret}" <<<"${existing}" && [[ ${force} -eq 0 ]]; then
    echo "❌ ${key_secret} is already set in ${signing_env}; replacing it strands installed try apps. Re-run with --force to replace it." >&2
    exit 1
  fi
  key_dir="$(mktemp -d)"
  trap 'rm -rf "${key_dir}"' EXIT
  chmod 700 "${key_dir}"
  key_file="${key_dir}/release-signing-key.pem"
  (umask 077 && openssl genpkey -algorithm ed25519 -out "${key_file}")
  chmod 600 "${key_file}"
  echo "📤 setting ${key_secret} in ${signing_env} (through stdin)"
  gh secret set "${key_secret}" --env "${signing_env}" --repo "${repo}" <"${key_file}"
  public_key="$(openssl pkey -in "${key_file}" -pubout)"
  rm -rf "${key_dir}"
  echo "✅ the signing key is set; the private half is gone from this machine"
  # Printed NOW, so a later failure never leaves a key set whose public half was never shown.
  echo "📝 the try apps' PUBLIC release key (also printed at the end):"
  echo "${public_key}"
fi

# ─── 3. the Cloudflare credentials, set from the variables read in step 0 ───────────────────────
if [[ ${dry_run} -eq 1 ]]; then
  for secret in "${token_secret}" "${account_secret}"; do
    echo "⚙️  [dry-run] would set ${secret} in ${deploy_env} through stdin: printf '%s' <value from the environment> | gh secret set ${secret} --env ${deploy_env}"
  done
else
  # `printf` is a shell builtin, so no process's arguments carry a value.
  printf '%s' "${cf_token}" | gh secret set "${token_secret}" --env "${deploy_env}" --repo "${repo}"
  echo "✅ ${token_secret} set in ${deploy_env}"
  printf '%s' "${cf_account}" | gh secret set "${account_secret}" --env "${deploy_env}" --repo "${repo}"
  echo "✅ ${account_secret} set in ${deploy_env}"
  unset cf_token cf_account
fi

# ─── 4. the public key and the next step ───────────────────────────────────────────────────────
echo "📝 the try apps' PUBLIC release key:"
echo "${public_key}"
echo "📝 NEXT STEP: save it as packages/app/release-signing-key.try.pub on rebuild/5.0-after, commit and push."
echo "   Then: gh workflow run pwa-pages-try.yaml --ref rebuild/5.0-after -f pr=<n>  deploys https://try-pr-<n>.ferretry-try.pages.dev."
