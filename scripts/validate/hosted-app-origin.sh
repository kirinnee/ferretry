#!/usr/bin/env bash
set -euo pipefail

# The hosted app's origin has ONE owner, and every build route asks the same script for it.
#
# WHY. Access, Connections and Logins each spelled `https://ferretry.pages.dev` themselves, so a build for another
# hosted app (the 5.0 preview at ferretry-v5.pages.dev) would have paired phones to one app, read the catalog from
# another and allowed a third in CORS, and nothing would have said so. The origin is now a build-time fact, like the
# relay directory origin (scripts/ci/relay-directory-origin.sh): one source module, one script that turns the
# switch (`FY_HOSTED_APP_ORIGIN`) into the app's define, the daemon's defines and the release key file.
#
# WHAT IS CHECKED.
#   1. Exactly one `export const DEFAULT_HOSTED_APP_ORIGIN` and one `export const HOSTED_APP_ORIGIN` exist under
#      packages/, both in the kernel's `contract/hosted-app.ts`.
#   2. No other non-test source, config or script under packages/, scripts/ or .github/ spells the production host
#      (a second literal). Tests and docs may; they describe the default, they do not decide it.
#   3. Every build route asks the script: the app build (`vite.config.ts`), the daemon compile (`compile.sh`), the
#      release (`build-release.ts`) and the signing scripts, and the Logins manifest derives its network host from the
#      constant instead of spelling it.
#   4. The script itself behaves: the production app by default with no define, a named app with its own origin,
#      key file and defines, and a refusal of anything but a plain https origin.
#   5. Only the preview's workflow and the try workflow set `FY_HOSTED_APP_ORIGIN`; production's must not. The try workflow sets
#      it only in the env of its build, sign and verify jobs, from the resolve job's output (`check_try_workflow`).
#      The preview's sets it exactly once,
#      under the workflow-level `env:` block (`--workflow-origin <file>` prints it or fails): the same line under
#      another top-level key leaves `env.FY_HOSTED_APP_ORIGIN` null while nix would still build the preview.
#   6. The nix build (nix/ferretry.nix) follows the same switch: `default` compiles with no define (byte for byte what
#      it was), and the separate `preview` output compiles with the origin the preview workflow names, through this
#      script's own --defines. A nix build is pure, so the preview is its own output and never a switch on `default`
#      (which lands on main). No origin is spelled in nix. Read from the derivations' build scripts, never built.
#   7. Every tracked shell script under scripts/ is committed executable (mode 100755). The app build, the daemon
#      compile and the signing scripts RUN them by path: a script committed 100644 fails with EACCES there, and a
#      caller that read the failure as "no output" once compiled a daemon for the production app, silently.
#
# SELF-TEST. Every run first plants each violation of (1) and (2) in a throwaway tree and requires the gate to catch
# it, then requires a clean tree to pass. `--root <dir>` checks another tree and skips the self-test and (3) to (6).

source_rel="packages/core/kernel/contract/hosted-app.ts"
production_host='ferretry\.pages\.dev'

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
    fail "a second literal of the production hosted app origin; import it from ${source_rel} instead:" || true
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
      echo "export const DEFAULT_HOSTED_APP_ORIGIN = 'https://ferretry.pages.dev';"
      echo "export const HOSTED_APP_ORIGIN = DEFAULT_HOSTED_APP_ORIGIN;"
    } >"${dir}/${source_rel}"
    # A test and a doc may name the host: they describe the default, they do not decide it.
    echo "const x = 'https://ferretry.pages.dev';" >"${dir}/packages/a/tests/t.ts"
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
  echo "export const SOMEWHERE = 'https://ferretry.pages.dev';" >"${dir}/packages/a/src/b.ts"
  expect_fail second-literal
  dir="$(plant literal-in-script)"
  echo "curl https://ferretry.pages.dev/x" >"${dir}/scripts/x.sh"
  expect_fail literal-in-script
  dir="$(plant literal-in-workflow)"
  echo "url: https://ferretry.pages.dev" >"${dir}/.github/w.yaml"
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
}

check_routes() {
  local script=scripts/ci/hosted-app-origin.sh status=0
  rg -q 'hosted-app-origin\.sh' packages/app/vite.config.ts || fail "packages/app/vite.config.ts must take the app's origin from ${script}" || status=1
  rg -q 'hosted-app-origin\.sh' packages/app/scripts/build-release.ts || fail "packages/app/scripts/build-release.ts must take its release key from ${script}" || status=1
  rg -q 'hosted-app-origin\.sh --defines' scripts/release/compile.sh || fail "scripts/release/compile.sh must take the daemon's defines from ${script}" || status=1
  # Captured as an assignment, never read through a process substitution: a failure inside `< <(...)` is ignored even
  # under `set -e`, and the daemon then compiled for the production app, silently.
  rg -q '^hosted_app_output="\$\(\./scripts/ci/hosted-app-origin\.sh --defines\)"$' scripts/release/compile.sh ||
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
    fail "${script} must print the production origin when no switch is set" || status=1
  [[ -z "$(env -u FY_HOSTED_APP_ORIGIN "${script}" --defines 2>/dev/null)" ]] ||
    fail "${script} must print no define for the production app" || status=1
  [[ "$(FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev "${script}")" == 'https://ferretry-v5.pages.dev' ]] ||
    fail "${script} must print the named origin" || status=1
  # Capture first, then match: `producer | rg -q` under pipefail fails with SIGPIPE when rg exits on its first match
  # while the producer is still writing (the --defines output grows a line once the preview key is committed).
  local named_key_file named_defines
  named_key_file="$(FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev "${script}" --key-file)" || named_key_file=''
  rg -q 'release-signing-key\.preview\.pub$' <<<"${named_key_file}" ||
    fail "${script} must name the preview key file for the preview app" || status=1
  named_defines="$(FY_HOSTED_APP_ORIGIN=https://ferretry-v5.pages.dev "${script}" --defines 2>/dev/null)" || named_defines=''
  rg -q '^__FY_HOSTED_APP_ORIGIN__="https://ferretry-v5\.pages\.dev"$' <<<"${named_defines}" ||
    fail "${script} must define the origin for a named app" || status=1
  if FY_HOSTED_APP_ORIGIN='https://ferretry-v5.pages.dev/path' "${script}" >/dev/null 2>&1; then
    fail "${script} must refuse an origin with a path" || status=1
  fi
  # THE KEY ALLOWLIST (review M1): a try app has the try key, and an origin that is not on the list FAILS (it used to fall
  # back to the preview key, silently).
  local try_origin='https://try-pr-123.ferretry-try.pages.dev' bad_origin
  named_key_file="$(FY_HOSTED_APP_ORIGIN="${try_origin}" "${script}" --key-file)" || named_key_file=''
  rg -q 'release-signing-key\.try\.pub$' <<<"${named_key_file}" ||
    fail "${script} must name the try key file for ${try_origin}" || status=1
  named_key_file="$(FY_HOSTED_APP_ORIGIN="${try_origin}" "${script}" --next-key-file)" || named_key_file=''
  rg -q 'release-signing-key\.try\.next\.pub$' <<<"${named_key_file}" ||
    fail "${script} must name the try next-key file for ${try_origin}" || status=1
  for bad_origin in https://preview.example https://try-pr-0.ferretry-try.pages.dev https://try-pr-01.ferretry-try.pages.dev \
    https://try-pr-12345678.ferretry-try.pages.dev https://try-pr-1.ferretry-try.pages.dev.example.com https://xtry-pr-1.ferretry-try.pages.dev \
    https://try-pr-1.other.pages.dev https://ferretry-try.pages.dev; do
    for mode in '' --key-file --next-key-file --defines; do
      if FY_HOSTED_APP_ORIGIN="${bad_origin}" "${script}" ${mode:+"${mode}"} >/dev/null 2>&1; then
        fail "${script} ${mode} must refuse the origin ${bad_origin}, which is on no allowlist" || status=1
      fi
    done
  done

  # Only the preview workflow and the try workflow name another app.
  local workflow
  for workflow in .github/workflows/*.yaml; do
    if [[ ${workflow} == .github/workflows/pwa-pages-v5.yaml ]]; then
      [[ "$(workflow_origin "${workflow}")" == 'https://ferretry-v5.pages.dev' ]] ||
        fail "${workflow} must set FY_HOSTED_APP_ORIGIN to the preview origin at workflow level" || status=1
    elif [[ ${workflow} == .github/workflows/pwa-pages-try.yaml ]]; then
      check_try_workflow "${workflow}" || status=1
    elif rg -q 'FY_HOSTED_APP_ORIGIN' "${workflow}"; then
      fail "${workflow} must not set FY_HOSTED_APP_ORIGIN; only the preview and the try app workflows build for another app" || status=1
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

# The nix route, read from the derivations' own build scripts (evaluated, never built): the production output asks
# nothing and defines nothing, the preview output asks the script with the workflow's origin and passes the defines.
# The origin a workflow sets at WORKFLOW level: `  FY_HOSTED_APP_ORIGIN: https://...` under the top-level `env:` key, before
# the next top-level key. The same line under any other top-level key (`run-name`, `jobs`, ...) leaves the workflow's
# `env.FY_HOSTED_APP_ORIGIN` null while nix would still build the preview, so it is refused, and so are a missing line
# and a duplicate. nix/ferretry.nix applies the same rule to the same file. Prints the origin or fails loudly.
workflow_origin() {
  local file="$1" found
  found="$(awk '
    /^[^ #\t][^:]*:/ { key = $0; sub(/:.*/, "", key) }
    /^  FY_HOSTED_APP_ORIGIN: / {
      anywhere++
      if (key == "env") { inenv++; value = $0; sub(/^  FY_HOSTED_APP_ORIGIN: /, "", value) }
    }
    END { printf "%d %d %s\n", inenv + 0, anywhere + 0, value }
  ' "${file}")" || {
    fail "could not read ${file}" || true
    return 1
  }
  local inenv anywhere value
  read -r inenv anywhere value <<<"${found}"
  if [[ ${inenv} -ne 1 || ${anywhere} -ne 1 ]]; then
    fail "${file} must set FY_HOSTED_APP_ORIGIN exactly once, under the workflow-level 'env:' block (found ${inenv} there, ${anywhere} in all)" || true
    return 1
  fi
  printf '%s\n' "${value}"
}

check_nix() {
  local status=0 system=x86_64-linux workflow=.github/workflows/pwa-pages-v5.yaml origin default_phase preview_phase v5_phase attr
  if rg -q 'pages\.dev' nix/ferretry.nix; then
    fail "nix/ferretry.nix spells a hosted app origin; it must read the preview's from ${workflow}" || status=1
  fi
  origin="$(workflow_origin "${workflow}")" || return 1
  [[ ${origin} =~ ^https://[^\ ]+$ ]] || {
    fail "${workflow} names no https FY_HOSTED_APP_ORIGIN (got '${origin}')" || true
    return 1
  }
  for attr in fy fyd; do
    default_phase="$(nix eval --raw ".#packages.${system}.${attr}.buildPhase")" || {
      fail "could not evaluate .#packages.${system}.${attr}.buildPhase" || true
      return 1
    }
    preview_phase="$(nix eval --raw ".#packages.${system}.${attr}-preview.buildPhase")" || {
      fail "could not evaluate .#packages.${system}.${attr}-preview.buildPhase" || true
      return 1
    }
    v5_phase="$(nix eval --raw ".#packages.${system}.${attr}-v5.buildPhase")" || {
      fail "could not evaluate .#packages.${system}.${attr}-v5.buildPhase" || true
      return 1
    }
    if [[ ${default_phase} == *hosted-app-origin* || ${default_phase} == *--define* ]]; then
      fail "the nix ${attr} output must compile with no hosted app define (it is main's default)" || status=1
    fi
    [[ ${preview_phase} == *"export FY_HOSTED_APP_ORIGIN=${origin}"* ]] ||
      fail "the nix ${attr}-preview output must set FY_HOSTED_APP_ORIGIN to ${origin} (the preview workflow's)" || status=1
    # shellcheck disable=SC2016 # the literal text of the derivation's build script
    [[ ${preview_phase} == *'hosted_app_output="$(bash ./scripts/ci/hosted-app-origin.sh --defines)"'* ]] ||
      fail "the nix ${attr}-preview output must capture scripts/ci/hosted-app-origin.sh --defines in an assignment" || status=1
    # shellcheck disable=SC2016 # the literal text of the derivation's build script
    [[ ${preview_phase} == *'"${hosted_app_defines[@]}"'* ]] ||
      fail "the nix ${attr}-preview output must pass those defines to every compile" || status=1
    # The preview is the TEST build: it is the one that carries the switch.
    [[ ${preview_phase} == *"export FY_TRY_INSTANCE=1"* ]] ||
      fail "the nix ${attr}-preview output must set FY_TRY_INSTANCE=1 (it is the test build)" || status=1
    # The real build of the same app: the same origin and defines, and NOT the test switch (a passkey stays on).
    [[ ${v5_phase} == *"export FY_HOSTED_APP_ORIGIN=${origin}"* ]] ||
      fail "the nix ${attr}-v5 output must set FY_HOSTED_APP_ORIGIN to ${origin} (the preview workflow's)" || status=1
    # shellcheck disable=SC2016 # the literal text of the derivation's build script
    [[ ${v5_phase} == *'hosted_app_output="$(bash ./scripts/ci/hosted-app-origin.sh --defines)"'* ]] ||
      fail "the nix ${attr}-v5 output must capture scripts/ci/hosted-app-origin.sh --defines in an assignment" || status=1
    # shellcheck disable=SC2016 # the literal text of the derivation's build script
    [[ ${v5_phase} == *'"${hosted_app_defines[@]}"'* ]] ||
      fail "the nix ${attr}-v5 output must pass those defines to every compile" || status=1
    if [[ ${v5_phase} == *FY_TRY_INSTANCE* ]]; then
      fail "the nix ${attr}-v5 output must not carry the test switch FY_TRY_INSTANCE (it is the real build: a passkey stays on)" || status=1
    fi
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
  if [[ ${1:-} == --workflow-origin ]]; then
    workflow_origin "${2:?--workflow-origin needs a workflow file}"
    return
  fi
  local root_dir
  root_dir="$(git rev-parse --show-toplevel)"
  cd "${root_dir}"
  self_test
  local status=0
  check_owner "${root_dir}" || status=1
  check_routes || status=1
  check_nix || status=1
  check_executable || status=1
  ((status == 0)) || exit 1
  echo "✅ the hosted app origin has one owner and every build route asks one script"
}

main "$@"
