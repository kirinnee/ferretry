#!/usr/bin/env bash
set -euo pipefail

# The hosted app's origin has ONE owner, and every build route asks the same script for it.
#
# WHY. Access, Connections and Logins each spelled the app's address themselves, so a build for another hosted app would have
# paired phones to one app, read the catalog from another and allowed a third in CORS, and nothing would have said so. The
# origin is now a build-time fact, like the relay directory origin (scripts/ci/relay-directory-origin.sh): one source module,
# one script that turns the switch (`FY_HOSTED_APP_ORIGIN`) into the app's define, the daemon's defines and the release key file.
# Ferretry 5 keeps https://ferretry-v5.pages.dev (a passkey and each browser's device key belong to the address); version 4 keeps
# https://ferretry.pages.dev for itself, and no 5.x build names it.
#
# WHAT IS CHECKED.
#   1. Exactly one `export const DEFAULT_HOSTED_APP_ORIGIN` and one `export const HOSTED_APP_ORIGIN` exist under
#      packages/, both in the kernel's `contract/hosted-app.ts`.
#   2. No other non-test source, config or script under packages/, scripts/ or .github/ spells the default host
#      (a second literal). Tests and docs may; they describe the default, they do not decide it.
#   3. Every build route asks the script: the app build (`vite.config.ts`), the daemon compile (`compile.sh`), the
#      release (`build-release.ts`) and the signing scripts, and the Logins manifest derives its network host from the
#      constant instead of spelling it.
#   4. The script itself behaves: the default app by default with the origin AND the key printed by --defines (never nothing), a try app
#      with its own origin, key file and defines, the test switch only on a test origin, and a refusal of anything but a plain https origin.
#   5. Only the try workflow sets `FY_HOSTED_APP_ORIGIN` (in the env of its build, sign and verify jobs, from the resolve job's output,
#      `check_try_workflow`). No other workflow does: the preview and production apps take the default.
#   6. The nix build (nix/ferretry.nix) follows the same script: the `default` and `v5` outputs are the REAL build, and `preview` is the TEST
#      build, the same app address with the test switch. The REAL build phase of each is evaluated and the script is run with exactly the
#      environment that phase exports: `default` and `v5` name the default origin, never version 4's address, and carry no test switch;
#      `preview` names the same origin and carries it. No origin is spelled in nix. Read from the derivations' build scripts, never built.
#   7. Every tracked shell script under scripts/ is committed executable (mode 100755). The app build, the daemon
#      compile and the signing scripts RUN them by path: a script committed 100644 fails with EACCES there, and a
#      caller that read the failure as "no output" once compiled a daemon for the production app, silently.
#   8. ADDRESS AND KEY BELONG TOGETHER (check_key_pairing). A passkey and each browser's device key hang on the address, and the signed
#      app is checked against the key. `known_keys` below is a small table, origin -> SHA-256 of that app's public release key (its DER
#      form, so line endings cannot matter). The default origin must have a line, and BOTH copies of the key
#      (packages/app/release-signing-key.pub and PRODUCTION_RELEASE_KEY in the Logins module) must have that hash. Moving the address, or
#      changing either key, fails until all three and the line are changed together, on purpose.
#
# SELF-TEST. Every run first plants each violation of (1) and (2) in a throwaway tree and requires the gate to catch
# it, then requires a clean tree to pass. `--root <dir>` checks another tree and skips the self-test and (3) to (6).

source_rel="packages/core/kernel/contract/hosted-app.ts"
app_key_rel="packages/app/release-signing-key.pub"
logins_key_rel="packages/plugins/logins/daemon/lib/shared/hosted.ts"
# origin -> SHA-256 (hex) of the DER of that app's public release key. ONE LINE PER ADDRESS THE DEFAULT HAS EVER BEEN; see check_key_pairing.
known_keys=(
  "https://ferretry-v5.pages.dev a0e2a71920e5b8ff5b8d53e57c73bcbd0146895c8f632c74d598f36eaa4f12be"
)
production_host='ferretry-v5\.pages\.dev'

fail() {
  echo "❌ $*" >&2
  return 1
}

# Source files under <root> the literal check covers: not tests, docs, generated output or dependencies.
literal_hits() {
  local root="$1"
  rg -n --no-heading "${production_host}" \
    --glob '!**/tests/**' --glob '!**/*.test.*' --glob '!**/node_modules/**' --glob '!**/dist/**' \
    --glob '!**/generated/**' --glob '!**/*.md' --glob '!**/scripts/validate/hosted-app-origin.sh' \
    --glob '!**/scripts/ci/hosted-app-origin.sh' --glob "!**/${source_rel}" \
    "${root}/packages" "${root}/scripts" "${root}/.github" 2>/dev/null || true
}

# The default origin and its two key copies belong together (item 8). Prints every problem; returns 1 if any.
check_key_pairing() {
  local root="$1" status=0 origin line expected="" from_file from_logins pem
  origin="$(sed -n "s/^export const DEFAULT_HOSTED_APP_ORIGIN = '\(https:\/\/[^']*\)';$/\1/p" "${root}/${source_rel}")"
  [[ -n ${origin} ]] || {
    fail "cannot read DEFAULT_HOSTED_APP_ORIGIN from ${source_rel}"
    return 1
  }
  for line in "${known_keys[@]}"; do
    [[ ${line%% *} != "${origin}" ]] || expected="${line##* }"
  done
  local how="Moving the address or changing a key is a real move: passkeys and paired devices hang on the address, and the signed app on the key. Do it on purpose: change DEFAULT_HOSTED_APP_ORIGIN, ${app_key_rel}, PRODUCTION_RELEASE_KEY in ${logins_key_rel} AND the known_keys line in scripts/validate/hosted-app-origin.sh together."
  if [[ -z ${expected} ]]; then
    fail "the default origin ${origin} has no line in known_keys (origin -> SHA-256 of its public release key). ${how}" || true
    return 1
  fi
  from_file="$(openssl pkey -pubin -in "${root}/${app_key_rel}" -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)" || from_file=''
  # shellcheck disable=SC2016 # the backticks are the literal text of the TypeScript template string
  pem="$(sed -n '/PRODUCTION_RELEASE_KEY = `/,/`;/p' "${root}/${logins_key_rel}" | sed -e 's/^.*`//' -e '/^;$/d' | sed -n '/BEGIN PUBLIC KEY/,/END PUBLIC KEY/p')"
  from_logins="$(printf '%s\n' "${pem}" | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | cut -d' ' -f1)" || from_logins=''
  [[ ${from_file} == "${expected}" ]] ||
    fail "${app_key_rel} does not have the key hash recorded for ${origin} (has ${from_file:-none}, the table says ${expected}). ${how}" || status=1
  [[ ${from_logins} == "${expected}" ]] ||
    fail "PRODUCTION_RELEASE_KEY in ${logins_key_rel} does not have the key hash recorded for ${origin} (has ${from_logins:-none}, the table says ${expected}). ${how}" || status=1
  return "${status}"
}

check_owner() {
  local root="$1" status=0 owners defaults
  mapfile -t defaults < <(rg -l --glob '*.ts' --glob '!**/tests/**' --glob '!**/node_modules/**' \
    '^export const DEFAULT_HOSTED_APP_ORIGIN = ' "${root}/packages" 2>/dev/null || true)
  if [[ ${#defaults[@]} -ne 1 || ${defaults[0]:-} != "${root}/${source_rel}" ]]; then
    fail "exactly one module, ${source_rel}, must export DEFAULT_HOSTED_APP_ORIGIN; found ${#defaults[@]}" || status=1
  fi
  mapfile -t owners < <(rg -l --glob '*.ts' --glob '!**/tests/**' --glob '!**/node_modules/**' \
    '^export const HOSTED_APP_ORIGIN\b' "${root}/packages" 2>/dev/null || true)
  if [[ ${#owners[@]} -ne 1 || ${owners[0]:-} != "${root}/${source_rel}" ]]; then
    fail "exactly one module, ${source_rel}, must declare HOSTED_APP_ORIGIN (others re-export it); found ${#owners[@]}" || status=1
  fi
  local hits
  hits="$(literal_hits "${root}")"
  if [[ -n ${hits} ]]; then
    fail "a second literal of the default hosted app origin; import it from ${source_rel} instead:" || true
    printf '%s\n' "${hits}" | sed 's/^/  /' >&2
    status=1
  fi
  return "${status}"
}

self_test() {
  local tmp
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '${tmp}'" RETURN
  plant() { # name, then optional file=content pairs applied after the clean tree
    local dir="${tmp}/$1"
    mkdir -p "${dir}/$(dirname "${source_rel}")" "${dir}/packages/a/src" "${dir}/packages/a/tests" "${dir}/scripts" "${dir}/.github"
    {
      echo "export const DEFAULT_HOSTED_APP_ORIGIN = 'https://ferretry-v5.pages.dev';"
      echo "export const HOSTED_APP_ORIGIN = DEFAULT_HOSTED_APP_ORIGIN;"
    } >"${dir}/${source_rel}"
    # A test and a doc may name the host: they describe the default, they do not decide it.
    echo "const x = 'https://ferretry-v5.pages.dev';" >"${dir}/packages/a/tests/t.ts"
    # shellcheck disable=SC2016 # the backticks are literal text planted in a fixture
    echo 're-export: `import { HOSTED_APP_ORIGIN }`' >"${dir}/packages/a/src/a.ts"
    printf '%s\n' "${dir}"
  }
  expect_fail() { # name
    check_owner "${tmp}/$1" 2>/dev/null && {
      echo "❌ self-test: the gate did not catch: $1" >&2
      exit 2
    }
    return 0
  }

  local dir
  dir="$(plant clean)"
  check_owner "${dir}" 2>/dev/null || {
    echo "❌ self-test: a clean tree was refused" >&2
    check_owner "${dir}" >&2 || true
    exit 2
  }

  dir="$(plant second-literal)"
  echo "export const SOMEWHERE = 'https://ferretry-v5.pages.dev';" >"${dir}/packages/a/src/b.ts"
  expect_fail second-literal
  dir="$(plant literal-in-script)"
  echo "curl https://ferretry-v5.pages.dev/x" >"${dir}/scripts/x.sh"
  expect_fail literal-in-script
  dir="$(plant literal-in-workflow)"
  echo "url: https://ferretry-v5.pages.dev" >"${dir}/.github/w.yaml"
  expect_fail literal-in-workflow
  dir="$(plant second-export)"
  echo "export const HOSTED_APP_ORIGIN = 'https://other.example';" >"${dir}/packages/a/src/c.ts"
  expect_fail second-export
  dir="$(plant second-default)"
  echo "export const DEFAULT_HOSTED_APP_ORIGIN = 'https://other.example';" >"${dir}/packages/a/src/d.ts"
  expect_fail second-default
  dir="$(plant no-source)"
  rm "${dir}/${source_rel}"
  expect_fail no-source
  self_test_key_pairing "${tmp}"
}

# Address and key together: plant a tree with two throwaway keys and the table for the first, and require each single change to be caught.
self_test_key_pairing() {
  local tmp="$1" a b origin=https://pair.example.test
  a="$(openssl genpkey -algorithm ed25519 | openssl pkey -pubout)"
  b="$(openssl genpkey -algorithm ed25519 | openssl pkey -pubout)"
  tree() { # name, origin, app key, logins key
    local dir="${tmp}/pair-$1"
    mkdir -p "${dir}/$(dirname "${source_rel}")" "${dir}/$(dirname "${app_key_rel}")" "${dir}/$(dirname "${logins_key_rel}")"
    echo "export const DEFAULT_HOSTED_APP_ORIGIN = '$2';" >"${dir}/${source_rel}"
    printf '%s\n' "$3" >"${dir}/${app_key_rel}"
    printf 'const PRODUCTION_RELEASE_KEY = \x60%s\n\x60;\n' "$4" >"${dir}/${logins_key_rel}"
    printf '%s\n' "${dir}"
  }
  local hash_a
  hash_a="$(printf '%s\n' "${a}" | openssl pkey -pubin -outform DER | sha256sum | cut -d' ' -f1)"
  pairing() { (known_keys=("${origin} ${hash_a}") && check_key_pairing "$1") >/dev/null 2>&1; }
  pairing "$(tree ok "${origin}" "${a}" "${a}")" || {
    echo "❌ self-test: a tree whose address and both keys agree with the table was refused" >&2
    exit 2
  }
  local case_name
  for case_name in address-only app-key-only logins-key-only both-keys-no-line; do
    case ${case_name} in
    address-only) dir="$(tree "${case_name}" https://other.example.test "${a}" "${a}")" ;;
    app-key-only) dir="$(tree "${case_name}" "${origin}" "${b}" "${a}")" ;;
    logins-key-only) dir="$(tree "${case_name}" "${origin}" "${a}" "${b}")" ;;
    both-keys-no-line) dir="$(tree "${case_name}" "${origin}" "${b}" "${b}")" ;;
    esac
    ! pairing "${dir}" || {
      echo "❌ self-test: the address/key pairing did not catch: ${case_name}" >&2
      exit 2
    }
  done
}

check_routes() {
  local script=scripts/ci/hosted-app-origin.sh status=0
  rg -q 'hosted-app-origin\.sh' packages/app/vite.config.ts || fail "packages/app/vite.config.ts must take the app's origin from ${script}" || status=1
  rg -q 'hosted-app-origin\.sh' packages/app/scripts/build-release.ts || fail "packages/app/scripts/build-release.ts must take its release key from ${script}" || status=1
  rg -q 'hosted-app-origin\.sh --defines' scripts/release/compile.sh || fail "scripts/release/compile.sh must take the daemon's defines from ${script}" || status=1
  # Captured as an assignment, never read through a process substitution: a failure inside `< <(...)` is ignored even
  # under `set -e`, and the daemon then compiled for the production app, silently.
  # The one allowed addition is the preview option (an argument compile.sh was given, never an inherited variable).
  rg -q '^hosted_app_output="\$\(\./scripts/ci/hosted-app-origin\.sh --defines( \$\{preview_test_build\[@\]\+"\$\{preview_test_build\[@\]\}"\})?\)"$' scripts/release/compile.sh ||
    fail "scripts/release/compile.sh must capture ${script} --defines in an assignment, so its failure stops the compile" || status=1
  if rg -q '< <\(\./scripts/ci/hosted-app-origin\.sh' scripts/release/compile.sh; then
    fail "scripts/release/compile.sh reads ${script} through a process substitution, which hides its failure" || status=1
  fi
  local signing
  for signing in sign-pwa-release verify-pwa-release check-pwa-release; do
    rg -q 'hosted-app-origin\.sh' "scripts/ci/${signing}.sh" || fail "scripts/ci/${signing}.sh must take its key file from ${script}" || status=1
  done
  rg -q 'new URL\(HOSTED_APP_ORIGIN\)' packages/plugins/logins/manifest.ts ||
    fail "packages/plugins/logins/manifest.ts must derive its catalog host from HOSTED_APP_ORIGIN" || status=1

  # The script's behaviour, run for real.
  [[ "$(env -u FY_HOSTED_APP_ORIGIN "${script}")" == "$(env -u FY_HOSTED_APP_ORIGIN "${script}" --default)" ]] ||
    fail "${script} must print the default origin when no switch is set" || status=1
  local default_defines default_key
  default_defines="$(env -u FY_HOSTED_APP_ORIGIN "${script}" --defines 2>/dev/null)" || default_defines=''
  rg -q '^__FY_HOSTED_APP_ORIGIN__="https://ferretry-v5\.pages\.dev"$' <<<"${default_defines}" ||
    fail "${script} must print the origin define for the default app (never nothing)" || status=1
  rg -q '^__FY_HOSTED_APP_RELEASE_KEY__="-----BEGIN PUBLIC KEY-----' <<<"${default_defines}" ||
    fail "${script} must print the release key define for the default app (never nothing)" || status=1
  if rg -q '__FY_TRY_INSTANCE__' <<<"${default_defines}"; then
    fail "${script} must not print the test switch without FY_TRY_INSTANCE=1" || status=1
  fi
  default_key="$(env -u FY_HOSTED_APP_ORIGIN "${script}" --key-file)" || default_key=''
  rg -q 'packages/app/release-signing-key\.pub$' <<<"${default_key}" ||
    fail "${script} must name release-signing-key.pub for the default app" || status=1
  [[ -e "$(dirname "${default_key}")/release-signing-key.preview.pub" ]] &&
    { fail "release-signing-key.preview.pub must not exist: the default app's key IS release-signing-key.pub" || status=1; }
  local test_defines
  test_defines="$(env -u FY_HOSTED_APP_ORIGIN FY_TRY_INSTANCE=1 "${script}" --defines --preview-test-build 2>/dev/null)" || test_defines=''
  rg -q '^__FY_TRY_INSTANCE__=true$' <<<"${test_defines}" ||
    fail "${script} must print the test switch for the default origin when FY_TRY_INSTANCE=1 and --preview-test-build is given" || status=1
  # An ordinary compile never carries the switch by itself: the environment alone, and any release tag beside it, are refused.
  if env -u FY_HOSTED_APP_ORIGIN FY_TRY_INSTANCE=1 "${script}" --defines >/dev/null 2>&1; then
    fail "${script} must refuse FY_TRY_INSTANCE=1 on the default origin without --preview-test-build" || status=1
  fi
  if env -u FY_HOSTED_APP_ORIGIN FY_RELEASE_TAG=v5.1.0 FY_TRY_INSTANCE=1 "${script}" --defines --preview-test-build >/dev/null 2>&1; then
    fail "${script} must refuse FY_TRY_INSTANCE=1 beside any release tag, a stable one too" || status=1
  fi
  if FY_HOSTED_APP_ORIGIN='https://ferretry-v5.pages.dev/path' "${script}" >/dev/null 2>&1; then
    fail "${script} must refuse an origin with a path" || status=1
  fi
  # THE KEY ALLOWLIST (review M1): a try app has the try key, and an origin that is not on the list FAILS (it used to fall
  # back to another app's key, silently). Version 4's address is on no list: a 5.x build never names it.
  local try_origin='https://try-pr-123.ferretry-try.pages.dev' bad_origin named_key_file
  named_key_file="$(FY_HOSTED_APP_ORIGIN="${try_origin}" "${script}" --key-file)" || named_key_file=''
  rg -q 'release-signing-key\.try\.pub$' <<<"${named_key_file}" ||
    fail "${script} must name the try key file for ${try_origin}" || status=1
  named_key_file="$(FY_HOSTED_APP_ORIGIN="${try_origin}" "${script}" --next-key-file)" || named_key_file=''
  rg -q 'release-signing-key\.try\.next\.pub$' <<<"${named_key_file}" ||
    fail "${script} must name the try next-key file for ${try_origin}" || status=1
  for bad_origin in https://ferretry.pages.dev https://preview.example https://try-pr-0.ferretry-try.pages.dev https://try-pr-01.ferretry-try.pages.dev \
    https://try-pr-12345678.ferretry-try.pages.dev https://try-pr-1.ferretry-try.pages.dev.example.com https://xtry-pr-1.ferretry-try.pages.dev \
    https://try-pr-1.other.pages.dev https://ferretry-try.pages.dev; do
    for mode in '' --key-file --next-key-file --defines; do
      if FY_HOSTED_APP_ORIGIN="${bad_origin}" "${script}" ${mode:+"${mode}"} >/dev/null 2>&1; then
        fail "${script} ${mode} must refuse the origin ${bad_origin}, which is on no allowlist" || status=1
      fi
    done
  done

  # Only the try workflow names another app; the preview workflow, like production's, takes the default.
  local workflow
  for workflow in .github/workflows/*.yaml; do
    if [[ ${workflow} == .github/workflows/pwa-pages-try.yaml ]]; then
      check_try_workflow "${workflow}" || status=1
    elif rg -q 'FY_HOSTED_APP_ORIGIN' "${workflow}"; then
      fail "${workflow} must not set FY_HOSTED_APP_ORIGIN; only the try app workflow builds for another app" || status=1
    fi
  done
  return "${status}"
}

# The try workflow names a DIFFERENT app per run, so it sets no literal and no workflow-level value: each of its three
# jobs that build, sign or verify takes FY_HOSTED_APP_ORIGIN from the `resolve` job's output (which derives
# https://try-pr-<n>.ferretry-try.pages.dev from a validated number), and nothing else in the file may set it, least of
# all the `build` job from its own checkout. The nix build does not read this workflow (a try app has no nix output).
check_try_workflow() {
  local file="$1" status=0 lines
  lines="$(rg -n 'FY_HOSTED_APP_ORIGIN' "${file}" | rg -v '^[0-9]+:[[:space:]]*#' || true)"
  [[ $(printf '%s\n' "${lines}" | rg -c '^[0-9]+:      FY_HOSTED_APP_ORIGIN: \$\{\{ needs\.resolve\.outputs\.origin \}\}$' || true) -eq 3 ]] ||
    fail "${file} must set FY_HOSTED_APP_ORIGIN exactly three times (the build, sign and verify jobs' env), each from needs.resolve.outputs.origin" || status=1
  [[ $(printf '%s\n' "${lines}" | rg -c 'FY_HOSTED_APP_ORIGIN' || true) -eq 3 ]] ||
    fail "${file} names FY_HOSTED_APP_ORIGIN somewhere other than those three job env lines (a workflow-level or step-level value, a literal origin)" || status=1
  return "${status}"
}

# The nix route, read from the derivations' own build scripts (evaluated, never built). For each output the REAL build phase is evaluated,
# and the script is then run with exactly the environment that phase exports (only the test switch can be one), so what is checked is
# what the build would compile in: version 4's address nowhere, the default origin and key in every build, the test switch in
# `preview` and in neither `default` nor `v5`.
# Whether <text> holds <line> as a whole ACTIVE line: leading blanks are ignored, but a line that merely contains it (a comment, a
# string, a longer command) is not it. A substring test passes on "# export FY_TRY_INSTANCE=1", which builds nothing.
# grep reads to the end (never -q): one that leaves at the first match closes the pipe on sed, and pipefail then says "not there".
has_line() {
  local text="$1" line="$2"
  sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' <<<"${text}" | grep -Fx -- "${line}" >/dev/null
}

# Every compile line of <text> passes the defines: there is at least one, and none lacks them.
every_compile_passes_defines() {
  local text="$1" total bad
  total="$(grep -c '^[[:space:]]*bun scripts/release/compile-executable.ts ' <<<"${text}" || true)"
  # shellcheck disable=SC2016 # the literal text of the derivation's build script
  bad="$(grep '^[[:space:]]*bun scripts/release/compile-executable.ts ' <<<"${text}" | grep -vc '"${hosted_app_defines\[@\]}"$' || true)"
  [[ ${total} -ge 1 && ${bad} -eq 0 ]]
}

check_nix() {
  local status=0 system=${NIX_SYSTEM:-x86_64-linux} attr output expected_origin phase defines
  local real_phase='' v5_phase=''
  if rg -q 'pages\.dev' nix/ferretry.nix; then
    fail "nix/ferretry.nix spells a hosted app origin; the origin is scripts/ci/hosted-app-origin.sh's alone" || status=1
  fi
  expected_origin="$(env -u FY_HOSTED_APP_ORIGIN -u FY_TRY_INSTANCE -u FY_RELEASE_TAG ./scripts/ci/hosted-app-origin.sh --default)" || return 1
  for attr in fy fyd; do
    for output in "${attr}" "${attr}-v5" "${attr}-preview"; do
      phase="$(nix eval --raw ".#packages.${system}.${output}.buildPhase")" || {
        fail "could not evaluate .#packages.${system}.${output}.buildPhase" || true
        return 1
      }
      [[ ${output} != "${attr}" ]] || real_phase="${phase}"
      [[ ${output} != "${attr}-v5" ]] || v5_phase="${phase}"
      # Whole ACTIVE lines, not a mention in a comment.
      # shellcheck disable=SC2016 # the literal text of the derivation's build script
      has_line "${phase}" 'hosted_app_output="$(bash ./scripts/ci/hosted-app-origin.sh --defines "${hosted_app_flags[@]}")"' ||
        fail "the nix ${output} output must capture scripts/ci/hosted-app-origin.sh --defines in an assignment, as its own line" || status=1
      every_compile_passes_defines "${phase}" ||
        fail "the nix ${output} output must pass those defines to every compile" || status=1
      [[ ${phase} != *FY_HOSTED_APP_ORIGIN=* ]] ||
        fail "the nix ${output} output must not set FY_HOSTED_APP_ORIGIN: the origin is the script's default" || status=1
      # Run the script as that phase would: the only variable a phase may export is the test switch.
      # The test build alone passes --preview-test-build (an argument, never inherited); no other build may name it.
      if has_line "${phase}" "export FY_TRY_INSTANCE=1"; then
        has_line "${phase}" "hosted_app_flags=(--preview-test-build)" ||
          fail "the nix ${output} output sets the test switch but not hosted_app_flags=(--preview-test-build): its own compile would be refused" || status=1
        defines="$(env -u FY_HOSTED_APP_ORIGIN -u FY_RELEASE_TAG FY_TRY_INSTANCE=1 ./scripts/ci/hosted-app-origin.sh --defines --preview-test-build)" || defines=''
      else
        [[ ${phase} != *--preview-test-build* ]] ||
          fail "the nix ${output} output names --preview-test-build, which only the test build may pass" || status=1
        defines="$(env -u FY_HOSTED_APP_ORIGIN -u FY_RELEASE_TAG -u FY_TRY_INSTANCE ./scripts/ci/hosted-app-origin.sh --defines)" || defines=''
      fi
      [[ ${defines} == *"__FY_HOSTED_APP_ORIGIN__=\"${expected_origin}\""* && ${defines} == *__FY_HOSTED_APP_RELEASE_KEY__=* ]] ||
        fail "the nix ${output} build must compile in the origin ${expected_origin} and its release key" || status=1
      if [[ ${phase} == *"//ferretry.pages.dev"* || ${defines} == *"//ferretry.pages.dev"* ]]; then
        fail "the nix ${output} build names version 4's address" || status=1
      fi
      if [[ ${output} == "${attr}-preview" ]]; then
        [[ ${defines} == *__FY_TRY_INSTANCE__=true* ]] ||
          fail "the nix ${output} build must carry the test switch (it is the test build)" || status=1
        # ...and names it exactly once: the active export, not a comment or a repeat inside the block.
        [[ "$(grep -c FY_TRY_INSTANCE <<<"${phase}")" -eq 1 ]] ||
          fail "the nix ${output} output must name FY_TRY_INSTANCE exactly once (the active export)" || status=1
      else
        [[ ${phase} != *FY_TRY_INSTANCE* && ${defines} != *__FY_TRY_INSTANCE__* ]] ||
          fail "the nix ${output} build must not carry the test switch FY_TRY_INSTANCE (it is the real build: a passkey stays on)" || status=1
      fi
    done
    [[ ${real_phase} == "${v5_phase}" ]] ||
      fail "the nix ${attr} and ${attr}-v5 outputs must be the same build (a machine on #v5 moves to the default and nothing changes)" || status=1
  done
  return "${status}"
}

check_executable() {
  local status=0 mode _ _ path
  while read -r mode _ _ path; do
    [[ ${mode} == 100755 ]] || fail "${path} is committed ${mode}; callers run it by path, so it must be 100755 (git update-index --chmod=+x)" || status=1
  done < <(git ls-files -s -- 'scripts/*.sh')
  return "${status}"
}

main() {
  if [[ ${1:-} == --root ]]; then
    check_owner "$(cd "${2:?--root needs a directory}" && pwd)"
    return
  fi
  local root_dir
  root_dir="$(git rev-parse --show-toplevel)"
  cd "${root_dir}"
  self_test
  local status=0
  check_owner "${root_dir}" || status=1
  check_key_pairing "${root_dir}" || status=1
  check_routes || status=1
  check_nix || status=1
  check_executable || status=1
  ((status == 0)) || exit 1
  echo "✅ the hosted app origin has one owner and every build route asks one script"
}

main "$@"
