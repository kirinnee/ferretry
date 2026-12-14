#!/usr/bin/env bash
set -euo pipefail
#
# The ONE build-time switch for WHICH hosted app a build belongs to: its origin, its release public key, and the
# defines that carry both into a daemon. Every consumer asks this script; none reads FY_HOSTED_APP_ORIGIN itself.
#
#   hosted-app-origin.sh                 the origin this build links to (stdout)
#   hosted-app-origin.sh --default       the production origin, read from the source module
#   hosted-app-origin.sh --key-file      the release public key file this build signs and verifies against
#   hosted-app-origin.sh --next-key-file the next-key file that goes with it
#   hosted-app-origin.sh --try-instance  `true` for a TRY build (see below), else `false`
#   hosted-app-origin.sh --defines       the daemon's `KEY=VALUE` build defines, one per line; NOTHING for the default
#
# THE SOURCE. The production origin is the one `export const DEFAULT_HOSTED_APP_ORIGIN` in
# `packages/core/kernel/contract/hosted-app.ts`. `scripts/validate/hosted-app-origin.sh` fails when a second literal
# appears anywhere else, the way `relay-config.sh` does for the relay directory.
#
# THE SWITCH. `FY_HOSTED_APP_ORIGIN` names another hosted app (the 5.0 preview sets https://ferretry-v5.pages.dev; a
# try app, one per pull request, sets https://try-pr-<n>.ferretry-try.pages.dev). It must be a plain https origin (no
# path, query, fragment or credentials), because it becomes a link a browser launcher opens, and it must be one of those
# known shapes (`key_file` below: any other origin is refused). Unset or blank is the production app, and then the key
# is `packages/app/release-signing-key.pub` and no define is passed, so an ordinary build is byte-for-byte what it was.
# A named app signs with its OWN key: `packages/app/release-signing-key.preview.pub` for the preview,
# `packages/app/release-signing-key.try.pub` for every try app, each committed on the branch that deploys it.
#
# THE TEST SWITCH. A build is a TEST build (`__FY_TRY_INSTANCE__=true`: two-hour pairing codes, no passkey, a red banner, a daemon that
# boots only where a test build may) only when BOTH `FY_TRY_INSTANCE=1` is set AND the origin is one of the two test origins: a try origin
# (`https://try-pr-<n>.ferretry-try.pages.dev`) or exactly the 5.0 preview (`https://ferretry-v5.pages.dev`). Only `fy-try`'s in-container
# compile (`scripts/local/try/lib.ts`), `pwa-pages-try.yaml`, `pwa-pages-v5.yaml` and the preview's own daemon compile set
# `FY_TRY_INSTANCE`; `scripts/validate/try-instance.sh` fails when anything else can. Unset, or any other value, is an ordinary
# build and NO define is passed. The same two shapes live in TypeScript as `testInstanceKind` (packages/core/kernel/contract/try-instance.ts).

# THE RELEASE-CANDIDATE SWITCH. `FY_RELEASE_TAG` is the git tag a release build is cut from (cd.yaml passes `github.ref_name`; nothing else
# sets it). Exactly `vX.Y.Z-rc.N` (the one pre-release spelling cd.yaml's `main-only` admits, only from `rebuild/5.0-after`) makes the build the
# 5.0 build for the preview's hosted app (`https://ferretry-v5.pages.dev`): the origin and its release key, and NOTHING ELSE. It is a REAL build
# (owner decision, 2026-12-12: "just give installation instructions for fresh (latest), which can include passkey and all that"): passkey and
# the two-minute pairing code stay on, so a release candidate never sets the test switch, and `FY_TRY_INSTANCE=1` beside an rc tag is refused.
# The rolling preview's tag, exactly `v5-preview` (rolling-preview.yaml, the one workflow that builds with it), is the same real 5.0 build:
# the preview's origin and key, passkey on, never the test switch.
# An explicit `FY_HOSTED_APP_ORIGIN` naming any other origin is refused too. Any other tag, or none, changes nothing, so every v4 release compiles byte for byte as
# before. It lives HERE, not in cd.yaml or goreleaser, because this script is the one place allowed to decide the origin or the test switch
# (scripts/validate/hosted-app-origin.sh and try-instance.sh refuse both names anywhere else).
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

preview_origin='https://ferretry-v5.pages.dev'
requested="$(printf '%s' "${FY_HOSTED_APP_ORIGIN:-}" | tr -d '[:space:]')"
# A `vX.Y.Z-rc.N` release tag builds for the 5.0 preview's app, as a real (non-test) build (see THE RELEASE-CANDIDATE SWITCH above);
# --default ignores it like every switch.
release_tag_re='^(v[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+|v5-preview)$'
if [[ ${FY_RELEASE_TAG:-} =~ ${release_tag_re} && ${1:-} != --default ]]; then
  [[ -z ${requested} || ${requested} == "${preview_origin}" ]] ||
    fail "FY_RELEASE_TAG=${FY_RELEASE_TAG} is a release candidate and builds for ${preview_origin}, not FY_HOSTED_APP_ORIGIN='${requested}'"
  [[ ${FY_TRY_INSTANCE:-} != 1 ]] ||
    fail "FY_RELEASE_TAG=${FY_RELEASE_TAG} is a release candidate, which is never a test build (it keeps its passkey); unset FY_TRY_INSTANCE"
  requested="${preview_origin}"
fi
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
#   the production origin                        -> release-signing-key.pub
#   https://ferretry-v5.pages.dev (the preview)  -> release-signing-key.preview.pub
#   https://try-pr-<n>.ferretry-try.pages.dev    -> release-signing-key.try.pub   (n: 1 to 7 digits, no leading zero)
try_origin_re='^https://try-pr-[1-9][0-9]{0,6}\.ferretry-try\.pages\.dev$'
key_file() {
  if [[ ${origin} == "${default_origin}" ]]; then
    printf '%s\n' "${app_dir}/release-signing-key.pub"
  elif [[ ${origin} == "${preview_origin}" ]]; then
    printf '%s\n' "${app_dir}/release-signing-key.preview.pub"
  elif [[ ${origin} =~ ${try_origin_re} ]]; then
    printf '%s\n' "${app_dir}/release-signing-key.try.pub"
  else
    fail "no release signing key is known for the hosted app origin '${origin}' (known: ${default_origin}, ${preview_origin}, https://try-pr-<n>.ferretry-try.pages.dev); add it to key_file() in scripts/ci/hosted-app-origin.sh"
  fi
}

# A TEST build: the opt-in AND a test origin (a try origin or the preview), both. An opt-in on any other origin is refused, never ignored.
try_instance=false
if [[ ${FY_TRY_INSTANCE:-} == 1 && ${1:-} != --default ]]; then
  [[ $origin =~ $try_origin_re || $origin == "${preview_origin}" ]] ||
    fail "FY_TRY_INSTANCE=1 needs a test origin (https://try-pr-<n>.ferretry-try.pages.dev or ${preview_origin}), not '${origin}'"
  try_instance=true
fi

# Every mode but --default (which ignores the switch) refuses an origin that has no key, before it prints or defines anything.
[[ ${1:-} == --default ]] || key_file >/dev/null

case "${1:-}" in
'') printf '%s\n' "${origin}" ;;
--default) printf '%s\n' "${default_origin}" ;;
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
  if [[ ${origin} != "${default_origin}" ]]; then
    printf '__FY_HOSTED_APP_ORIGIN__="%s"\n' "${origin}"
    if [[ -f ${key} ]]; then
      printf '__FY_HOSTED_APP_RELEASE_KEY__=%s\n' "$(json_string <"${key}")"
    else
      echo "⚠️  ${key} is not committed yet: this daemon will not trust the catalog ${origin} serves (run scripts/local/setup-pwa-release-v5.sh, commit the key)" >&2
    fi
  fi
  if [[ $try_instance == true ]]; then printf '__FY_TRY_INSTANCE__=true\n'; fi
  ;;
*) fail "usage: hosted-app-origin.sh [--default | --key-file | --next-key-file | --try-instance | --defines]" ;;
esac
