#!/usr/bin/env bash
set -euo pipefail
#
# The ONE build-time switch for WHICH hosted app a build belongs to: its origin, its release public key, and the
# defines that carry both into a daemon. Every consumer asks this script; none reads FY_HOSTED_APP_ORIGIN itself.
#
#   hosted-app-origin.sh                 the origin this build links to (stdout)
#   hosted-app-origin.sh --default       the default origin, read from the source module
#   hosted-app-origin.sh --accepted      every address a build accepts, one per line: the default, then ALSO_ACCEPTED_HOSTED_APP_ORIGINS
#   hosted-app-origin.sh --key-file      the release public key file this build signs and verifies against
#   hosted-app-origin.sh --next-key-file the next-key file that goes with it
#   hosted-app-origin.sh --try-instance  `true` for a TRY build (see below), else `false`
#   hosted-app-origin.sh --defines       the daemon's `KEY=VALUE` build defines, one per line: ALWAYS the origin and the key
#
# THE SOURCE. The default origin (Ferretry 5's app, https://ferretry-v5.pages.dev; version 4 keeps https://ferretry.pages.dev for
# itself and no 5.x build names it) is the one `export const DEFAULT_HOSTED_APP_ORIGIN` in
# `packages/core/kernel/contract/hosted-app.ts`. `scripts/validate/hosted-app-origin.sh` fails when a second literal
# appears anywhere else, the way `relay-config.sh` does for the relay directory.
#
# THE SWITCH. `FY_HOSTED_APP_ORIGIN` names another hosted app (a try app, one per pull request, sets
# https://try-pr-<n>.ferretry-try.pages.dev). It must be a plain https origin (no path, query, fragment or credentials), because it
# becomes a link a browser launcher opens, and it must be one of the known shapes (`key_file` below: any other origin is refused).
# Unset or blank is the default app, and then the key is `packages/app/release-signing-key.pub`. A try app signs with its OWN key,
# `packages/app/release-signing-key.try.pub`. The default's origin and key are always printed by --defines, so a build never depends on
# a define being absent.
#
# THE TEST SWITCH. A build is a TEST build (`__FY_TRY_INSTANCE__=true`: two-hour pairing codes, no passkey, a red banner, a daemon that
# boots only where a test build may) only when `FY_TRY_INSTANCE=1` is set AND the origin is one of the two test origins: a try origin
# (`https://try-pr-<n>.ferretry-try.pages.dev`) or the default origin, which is the owner's preview address. The address alone never makes
# a test build: without the switch the same address is a real build. Only `fy-try`'s in-container compile (`scripts/local/try/lib.ts`),
# `pwa-pages-try.yaml` and the preview's own daemon compile (the nix `preview` output) set `FY_TRY_INSTANCE`;
# `scripts/validate/try-instance.sh` fails when anything else can. Unset, or any other value, is an ordinary build and NO test define is
# passed. The same two shapes live in TypeScript as `testInstanceKind` (packages/core/kernel/contract/try-instance.ts).
#
# THE RELEASE-CANDIDATE SWITCH. `FY_RELEASE_TAG` is the git tag a release build is cut from (cd.yaml passes `github.ref_name`; nothing else
# sets it). Exactly `vX.Y.Z-rc.N` or the rolling preview's `v5-preview` makes the build the REAL 5 build for the default app: its origin
# and key, and NOTHING ELSE (owner decision, 2026-12-12: passkey and the two-minute pairing code stay on). It never sets the test
# switch, so `FY_TRY_INSTANCE=1` beside such a tag is refused, and so is an explicit `FY_HOSTED_APP_ORIGIN` naming another origin. Any other
# tag, or none, changes nothing. It lives HERE, not in cd.yaml or goreleaser, because this script is the one place allowed to decide the
# origin or the test switch (scripts/validate/hosted-app-origin.sh and try-instance.sh refuse both names anywhere else).
#
# Path/origin queries need only shell tools (the Pages sign job uses them).
# --defines also uses Bun, already required by every daemon build, to validate keys.

repository="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source_module="${repository}/packages/core/kernel/contract/hosted-app.ts"
app_dir="${repository}/packages/app"

fail() {
  echo "❌ $*" >&2
  exit 1
}

default_origin="$(sed -n "s/^export const DEFAULT_HOSTED_APP_ORIGIN = '\(https:\/\/[^']*\)';$/\1/p" "${source_module}")"
[[ -n ${default_origin} ]] || fail "${source_module} must export DEFAULT_HOSTED_APP_ORIGIN as an https origin"

requested="$(printf '%s' "${FY_HOSTED_APP_ORIGIN:-}" | tr -d '[:space:]')"
# A `vX.Y.Z-rc.N` release tag builds for the default app, as a real (non-test) build (see THE RELEASE-CANDIDATE SWITCH above);
# --default ignores it like every switch.
release_tag_re='^(v[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+|v5-preview)$'
if [[ ${FY_RELEASE_TAG:-} =~ ${release_tag_re} && ${1:-} != --default ]]; then
  [[ -z ${requested} || ${requested} == "${default_origin}" ]] ||
    fail "FY_RELEASE_TAG=${FY_RELEASE_TAG} is a release candidate and builds for the default app ${default_origin}, not FY_HOSTED_APP_ORIGIN='${requested}'"
  [[ ${FY_TRY_INSTANCE:-} != 1 ]] ||
    fail "FY_RELEASE_TAG=${FY_RELEASE_TAG} is a release candidate, which is never a test build (it keeps its passkey); unset FY_TRY_INSTANCE"
  requested=''
fi
# ANY release tag (a stable one too) is a real build: the test switch beside it is refused, never ignored.
[[ -z ${FY_RELEASE_TAG:-} || ${FY_TRY_INSTANCE:-} != 1 || ${1:-} == --default ]] ||
  fail "FY_RELEASE_TAG=${FY_RELEASE_TAG} is a release, which is never a test build (it keeps its passkey); unset FY_TRY_INSTANCE"
# The option that allows the test switch on the DEFAULT address (the preview's own compile). It is an ARGUMENT, so it is never inherited
# from an environment the way the switch is. Taken out of the arguments here; every mode below reads the rest.
preview_test_build=false
args=()
for argument in "$@"; do
  if [[ ${argument} == --preview-test-build ]]; then preview_test_build=true; else args+=("${argument}"); fi
done
set -- ${args[@]+"${args[@]}"}
origin="${default_origin}"
if [[ -n ${requested} ]]; then
  [[ ${requested} =~ ^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$ ]] ||
    fail "FY_HOSTED_APP_ORIGIN must be a plain https origin (no path, query, fragment or credentials), not '${requested}'"
  origin="${requested}"
fi

# A JSON string literal for a build define (the PEM's newlines become \n).
json_string() {
  awk 'BEGIN { printf "\"" } { gsub(/\\/, "\\\\"); gsub(/"/, "\\\""); printf "%s%s", sep, $0; sep = "\\n" } END { printf "\\n\"" }'
}

# EXPLICIT ALLOWLIST: every origin a build may name maps to exactly one key, and any other origin FAILS. It used to fall
# back to the preview's key, so a typo or a new origin compiled the wrong key in silently (review M1).
#   the default origin                           -> release-signing-key.pub
#   https://try-pr-<n>.ferretry-try.pages.dev    -> release-signing-key.try.pub   (n: 1 to 7 digits, no leading zero)
try_origin_re='^https://try-pr-[1-9][0-9]{0,6}\.ferretry-try\.pages\.dev$'
key_file() {
  if [[ ${origin} == "${default_origin}" ]]; then
    printf '%s\n' "${app_dir}/release-signing-key.pub"
  elif [[ ${origin} =~ ${try_origin_re} ]]; then
    printf '%s\n' "${app_dir}/release-signing-key.try.pub"
  else
    fail "no release signing key is known for the hosted app origin '${origin}' (known: ${default_origin}, https://try-pr-<n>.ferretry-try.pages.dev); add it to key_file() in scripts/ci/hosted-app-origin.sh"
  fi
}

# A TEST build: the opt-in AND a test origin (a try origin or the default), both. An opt-in on any other origin is refused, never ignored.
try_instance=false
if [[ ${FY_TRY_INSTANCE:-} == 1 && ${1:-} != --default ]]; then
  [[ $origin =~ $try_origin_re || $origin == "${default_origin}" ]] ||
    fail "FY_TRY_INSTANCE=1 needs a test origin (https://try-pr-<n>.ferretry-try.pages.dev or ${default_origin}), not '${origin}'"
  [[ $origin != "${default_origin}" || ${preview_test_build} == true ]] ||
    fail "FY_TRY_INSTANCE=1 on the default app ${default_origin} is refused: an ordinary build never carries the test switch. Only the preview's own compile passes --preview-test-build"
  try_instance=true
elif [[ ${preview_test_build} == true ]]; then
  fail "--preview-test-build without FY_TRY_INSTANCE=1 builds nothing: the option only allows the switch on the default app"
fi

# Every mode but --default (which ignores the switch) refuses an origin that has no key, before it prints or defines anything.
[[ ${1:-} == --default ]] || key_file >/dev/null

case "${1:-}" in
'') printf '%s\n' "${origin}" ;;
--default) printf '%s\n' "${default_origin}" ;;
--accepted)
  # The list is ONE line in the source module (`= ['https://a', 'https://b'];`). A list that is not found there (a formatter broke it over
  # several lines, the line was renamed) or holds an entry that is not a plain https origin is a FAILURE, never a shorter list: a second
  # address that silently drops out of the check is an address nobody checks.
  declaration='^export const ALSO_ACCEPTED_HOSTED_APP_ORIGINS: readonly string\[\] = \[(.*)\];$'
  [[ "$(grep -cE "${declaration}" "${source_module}" || true)" -eq 1 ]] ||
    fail "ALSO_ACCEPTED_HOSTED_APP_ORIGINS must be declared on ONE line in ${source_module} (\"= ['https://a', 'https://b'];\"); it was not found, so the accepted addresses cannot be read"
  also_line="$(sed -nE "s/${declaration}/\1/p" "${source_module}")"
  listed="$(grep -oE "'[^']*'" <<<"${also_line}" | tr -d "'" || true)"
  plain='^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'
  # Every item between the brackets must be a quoted plain origin: count the commas too, so a double-quoted or bare entry cannot slip by.
  items="$(awk -F, '{ print NF }' <<<"${also_line}")"
  [[ -z ${also_line// /} || ${items} -eq "$(grep -c . <<<"${listed}")" ]] ||
    fail "ALSO_ACCEPTED_HOSTED_APP_ORIGINS holds an entry that is not a single-quoted string"
  accepted_out="${default_origin}"
  while IFS= read -r entry; do
    [[ -n ${entry} ]] || continue
    [[ ${entry} =~ ${plain} ]] || fail "ALSO_ACCEPTED_HOSTED_APP_ORIGINS holds '${entry}', which is not a plain https origin"
    [[ ${entry} == "${default_origin}" ]] || accepted_out+=$'\n'"${entry}"
  done <<<"${listed}"
  printf '%s\n' "${accepted_out}"
  ;;
--try-instance) printf '%s\n' "${try_instance}" ;;
--key-file) key_file ;;
--next-key-file)
  next_key="$(key_file)"
  printf '%s\n' "${next_key%.pub}.next.pub"
  ;;
--defines)
  key="$(key_file)"
  if [[ -f ${key} ]]; then
    # Validate before emitting ANY defines. createPublicKey alone also accepts a
    # private key: require the public SPKI envelope as well as the Ed25519 type.
    if ! bun -e '
      const { createPublicKey } = require("node:crypto");
      const pem = require("node:fs").readFileSync(process.argv[1], "utf8");
      if (!pem.startsWith("-----BEGIN PUBLIC KEY-----") ||
          createPublicKey(pem).asymmetricKeyType !== "ed25519") process.exit(1);
    ' "${key}" >/dev/null 2>&1; then
      fail "selected release signing key must be a valid Ed25519 public key"
    fi
  fi
  # ALWAYS both lines, the default app too: nothing downstream may read "no define" as "the default". The default app's key is
  # committed with the source, so a missing file is an error; a try app's key is committed on the branch that deploys it (a warning).
  # Everything is decided BEFORE anything is printed, so a refusal leaves no half answer.
  key_define=''
  if [[ -f ${key} ]]; then
    key_define="__FY_HOSTED_APP_RELEASE_KEY__=$(json_string <"${key}")"
  elif [[ ${origin} == "${default_origin}" ]]; then
    fail "${key} is missing: the default app's release key is committed with the source"
  else
    echo "⚠️  ${key} is not committed yet: this daemon will not trust the catalog ${origin} serves (commit the key)" >&2
  fi
  printf '__FY_HOSTED_APP_ORIGIN__="%s"\n' "${origin}"
  [[ -z ${key_define} ]] || printf '%s\n' "${key_define}"
  if [[ $try_instance == true ]]; then printf '__FY_TRY_INSTANCE__=true\n'; fi
  ;;
*) fail "usage: hosted-app-origin.sh [--default | --accepted | --key-file | --next-key-file | --try-instance | --defines]" ;;
esac
