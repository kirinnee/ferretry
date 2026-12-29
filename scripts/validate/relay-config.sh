#!/usr/bin/env bash
set -euo pipefail

# The hosted relay has no test that can fail for it.
#
# Its Worker config, its deploy workflow and the operator control plane only meet each other in
# production: `bun test` never reads `wrangler.hosted.json`, and the first execution of the deploy
# job's shell is the real one, against the real account. That gap already cost one shipped defect —
# every operator mutation echoed the GET response back as the PUT body, `updatedAt` and all, and the
# strict endpoint rejected all of them, so the relay could not be enabled and the kill switch could
# not be flipped. Nothing in CI noticed, because nothing in CI looked.
#
# So this gate looks. Where it can, it does so by BEHAVIOUR rather than by prose: the jq programs
# below are the exact strings the workflow runs, asserted to be present in the workflow AND executed
# here against a representative control-plane response. A projection that stops producing the strict
# document fails here, at pre-commit, instead of at 3am against production.

root_dir="$(git rev-parse --show-toplevel)"
#
# FERRETRY 5.0. The relay Worker is the Connections plugin's (`packages/plugins/connections/worker/`) and the
# link store the Registry plugin's (`packages/plugins/registry/worker/`), each a copy of today's
# `packages/relay` Worker files at the same relative paths. Until a port has landed its Worker, the checks
# that read that Worker's own files are reported as PENDING by name, and every check on the workflows, the
# build scripts and the operator projections still runs: those files exist now, and they are what deploys.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

relay_dir="packages/plugins/connections/worker"
link_store_dir="packages/plugins/registry/worker"
hosted_config="${relay_dir}/wrangler.hosted.json"
byo_config="${relay_dir}/wrangler.jsonc"
workflow=".github/workflows/relay-hosted.yaml"
ci_workflow=".github/workflows/ci.yaml"
ci_build="scripts/ci/build-checks.sh"
worker="${relay_dir}/src/adapters/worker.ts"
control="${relay_dir}/src/adapters/hosted-control.ts"

relay_ported=0
[[ -f ${hosted_config} ]] && relay_ported=1
link_store_ported=0
[[ -f ${link_store_dir}/wrangler.link-store.hosted.json ]] && link_store_ported=1
pending=()

fail() {
  echo "❌ $*" >&2
  exit 1
}

if ((relay_ported)); then
  # ─── the Worker configuration ─────────────────────────────────────────────────────────────────

  assert_hosted() {
    jq -e "$1" "${hosted_config}" >/dev/null 2>&1 || fail "${hosted_config}: $2"
  }

  # `RELAY_MODE` is the whole hosted/self-hosted switch. Lose it and `relayMode()` reads the
  # deployment as self-hosted, which serves the fingerprints in `RELAY_DAEMON_IDS` — an unset list,
  # so the hosted relay would answer 404 for everybody while looking perfectly healthy.
  assert_hosted '.vars.RELAY_MODE == "hosted"' 'vars.RELAY_MODE must be "hosted"'
  # An allowlist here is a contradiction the code cannot report: hosted mode never consults it, so a
  # fingerprint list would read as access control while enforcing nothing.
  assert_hosted '.vars | has("RELAY_DAEMON_IDS") | not' 'a hosted deployment must not carry RELAY_DAEMON_IDS'
  assert_hosted '.main == "src/adapters/worker.ts"' 'main must stay the Worker entry that exports both Durable Objects'
  # The deploy job derives this deployment's public origin from the Worker name plus the account's
  # workers.dev subdomain. A rename would leave the workflow probing a hostname that does not exist,
  # and the failure would be an opaque curl error rather than anything naming the cause.
  assert_hosted '.name == "ferretry-hosted-relay"' 'name is the origin the deploy workflow derives; it cannot drift alone'
  assert_hosted '.workers_dev == true' 'workers.dev must stay enabled; it is the origin discovery falls back to'
  # Workers Logs ingestion is billed per event and the hosted relay serves every connected daemon, so observability
  # stays OFF (owner cost decision, v4 #3172). Turning it back on is a deliberate, reviewed edit to this one value.
  assert_hosted '.observability.enabled == false' 'observability must stay disabled to avoid Workers Logs ingestion costs'
  # The capability gate (docs/relay-protocol.md §5, §13) is ON: the hosted relay refuses a daemon that does not announce
  # hibernate-v1 with close code 4434 (owner decision 2026-12-11: "refuse it"). Changing it is a deliberate, reviewed edit
  # to this one value, never a side effect of some other change to the file.
  assert_hosted '.vars.REQUIRE_DAEMON_CAPS == "hibernate-v1"' 'vars.REQUIRE_DAEMON_CAPS must be "hibernate-v1" (the capability gate is on)'
  # The self-hosted template turns Workers Logs off too: that operator's own account would pay for ingestion.
  rg -q '"observability": \{ "enabled": false \}' "${byo_config}" ||
    fail "${byo_config} must keep observability disabled (Workers Logs ingestion costs)"

  # Three bindings, exactly. `RENDEZVOUS` carries sessions; `RELAY_CONTROL` is the single global meter,
  # kill switch and admission controller. Without it every hosted request refuses with "hosted relay
  # accounting is unavailable" — fail-closed, but completely dead. `TUNNEL_CONTROL` is the tunnel
  # provisioner (relay-protocol.md §15); without it the tunnel service advertises `available: false`.
  assert_hosted '
  [.durable_objects.bindings[] | {name, class_name}] | sort_by(.name) == [
    {name: "RELAY_CONTROL", class_name: "HostedRelayControlDurableObject"},
    {name: "RENDEZVOUS", class_name: "RendezvousDurableObject"},
    {name: "TUNNEL_CONTROL", class_name: "HostedTunnelControlDurableObject"}
  ]
' 'durable_objects.bindings must bind exactly RENDEZVOUS, RELAY_CONTROL and TUNNEL_CONTROL to their classes'

  # The link store (relay-protocol.md §17) is a SEPARATE Worker reached through one service binding. The
  # binding names the store Worker by its deployed name, so that name is read from the store's own
  # configuration rather than typed twice. Two failure shapes are worth a gate: a renamed store leaves this
  # binding pointing at nothing, so the relay would either fail to publish or serve every store path as
  # unavailable; and the dispatch silently never matching `env.LINK_STORE`.
  if ((link_store_ported)); then
    link_store_service="$(jq -r '.name' ${link_store_dir}/wrangler.link-store.hosted.json)"
    [[ -n ${link_store_service} && ${link_store_service} != null ]] ||
      fail "${link_store_dir}/wrangler.link-store.hosted.json has no name for the relay's LINK_STORE binding to target"
    jq -e --arg service "${link_store_service}" '
  .services == [{binding: "LINK_STORE", service: $service}]
' "${hosted_config}" >/dev/null 2>&1 ||
      fail "${hosted_config}: services must be exactly the LINK_STORE binding to the Worker named ${link_store_service}"
    rg -qF -- 'LINK_STORE?: LinkStoreBinding' "${worker}" ||
      fail "${worker} must read the LINK_STORE service binding that ${hosted_config} declares"
  fi
  # A self-hosted relay must never reach for Ferretry's store: the target Worker does not exist in its account.
  if rg -q 'LINK_STORE|"services"' "${byo_config}"; then
    fail "${byo_config} must not bind the hosted link store; a self-hosted relay's account has no such Worker"
  fi

  # SQLite-backed classes are what the Workers Free plan allows, and `new_classes` would silently
  # provision the key-value backend instead — a different storage product under the same code.
  assert_hosted '
  ([.migrations[].new_sqlite_classes // []] | flatten | sort)
    == ["HostedRelayControlDurableObject", "HostedTunnelControlDurableObject", "RendezvousDurableObject"]
' 'migrations must declare every Durable Object class as new_sqlite_classes'
  # A deployed migration is history Cloudflare has already applied. Editing `v1` instead of adding a tag
  # is refused at deploy time at best, and at worst re-describes classes that hold every live row.
  assert_hosted '
  .migrations[0] == {tag: "v1", new_sqlite_classes: ["RendezvousDurableObject", "HostedRelayControlDurableObject"]}
' 'migration v1 is applied history and must never change; add a new tag instead'
  assert_hosted '[.migrations[].tag] | length == (unique | length)' 'migration tags must be unique'
  assert_hosted '[.migrations[] | keys[]] | index("new_classes") | not' 'migrations must not use the key-value new_classes backend'

  # A class named in a migration that the entry module does not export is a deploy-time failure in
  # production and nothing at all here, so check the two halves agree.
  for class_name in RendezvousDurableObject HostedRelayControlDurableObject HostedTunnelControlDurableObject; do
    rg -q "\b${class_name}\b" "${worker}" ||
      fail "${worker} does not export ${class_name}, which ${hosted_config} deploys"
  done

  # The opposite drift, and the dangerous one: hosted mode skips the fingerprint allowlist entirely
  # because it serves everybody. Setting it in the bring-your-own config would turn somebody's private
  # relay into an open one, silently, with their account paying for it.
  if rg -q '"RELAY_MODE"' "${byo_config}"; then
    fail "${byo_config} must never set RELAY_MODE; hosted mode ignores the fingerprint allowlist"
  fi
  rg -q '"RELAY_DAEMON_IDS"' "${byo_config}" ||
    fail "${byo_config} must keep RELAY_DAEMON_IDS; it is the whole access control of a self-hosted relay"

else
  pending+=("the relay Worker configuration and Durable Object classes (${relay_dir})")
fi

# ─── the deploy and control workflow ──────────────────────────────────────────────────────────

rg -qF -- '--config wrangler.hosted.json' "${workflow}" ||
  fail "${workflow} must deploy and set secrets against ${hosted_config}"
rg -qF -- './scripts/ci/quick.sh' "${ci_workflow}" || fail "${ci_workflow} must run the quick set"
rg -qF -- './scripts/ci/build-checks.sh' scripts/ci/quick-part.sh || fail 'the quick build part must run the Worker rehearsals'
rg -qF -- 'wrangler deploy --dry-run --config wrangler.jsonc' "${ci_build}" ||
  fail "${ci_build} must compile the self-hosted relay configuration"
rg -qF -- 'wrangler deploy --dry-run --config wrangler.hosted.json' "${ci_build}" ||
  fail "${ci_build} must compile the hosted relay configuration"
# A clean Actions checkout has no node_modules. Both the credential-free rehearsal and the real
# deployment must install from inside the relay package before Wrangler bundles workspace imports;
# otherwise its workspace imports and zod disappear only in CI/production while a prepared developer
# checkout keeps passing. Keep this package-local, matching the repository's other build scripts.
rg -U -q "cd ${relay_dir}[[:space:]]*"$'\n'"[[:space:]]*bun install --frozen-lockfile" "${workflow}" ||
  fail "${workflow} must install locked relay workspace dependencies before Wrangler runs"
# The consolidated quick set installs all workspaces once before any child starts.
rg -U -q 'scripts/ci/setup.sh\nexport FY_CI_SETUP_DONE=1' scripts/ci/quick.sh ||
  fail 'the quick set must install locked workspace dependencies before its parallel builds'
rg -qF -- 'bun install --frozen-lockfile' scripts/local/setup.sh || fail 'shared setup must install locked dependencies'
if rg -qF -- 'bunx wrangler' "${workflow}"; then
  fail "${workflow} must use the flake-locked Wrangler, not resolve npm latest with bunx"
fi

# The derived operator bearer is a digest of a registered secret, not the secret, so GitHub masks
# nothing about it on its own. Both jobs must register it before use.
mask_count="$(rg -cF -- '::add-mask::$operator_token' "${workflow}" || true)"
[[ ${mask_count} -ge 2 ]] ||
  fail "${workflow} must mask the derived operator bearer in both the deploy and control jobs"

if ((relay_ported)); then
  # Constants the workflow addresses by hand. Renaming one in the adapter and not the other turns
  # every operator request into a 404 that no test would see.
  pinned_path() {
    rg -o "$1 = '[^']*'" "${control}" | sed "s/.*'\\(.*\\)'/\\1/" | head -n 1
  }
  for constant in HOSTED_RELAY_OPERATOR_CONFIG_PATH HOSTED_RELAY_OPERATOR_METRICS_PATH HOSTED_RELAY_PUBLIC_PATH; do
    path="$(pinned_path "${constant}")"
    [[ -n ${path} ]] || fail "${control} no longer declares ${constant}"
    rg -qF -- "${path}" "${workflow}" ||
      fail "${workflow} does not address ${path}, the route ${constant} declares"
  done

  rg -qF -- "https://$(jq -r '.name' "${hosted_config}").\$worker_subdomain.workers.dev" "${workflow}" ||
    fail "${workflow} derives an origin that does not match the Worker name in ${hosted_config}"
else
  pending+=("the operator routes and Worker name the workflow addresses (${control}, ${hosted_config})")
fi

# ─── the tunnel pool: one secret, two names, never in an argument ─────────────────────────────
#
# The pool is a list of Cloudflare API tokens. Its source of truth is the GitHub secret
# HOSTED_TUNNEL_ACCOUNTS and the Worker reads it as TUNNEL_ACCOUNTS (relay-protocol.md §15). A rename on
# either side leaves the tunnel service advertising `available: false` with nothing failing anywhere,
# and a value passed as an argument is readable by every process on the runner.
tunnel_control="${relay_dir}/src/adapters/hosted-tunnel-control.ts"
tunnel_contract="packages/plugins/connections/contract/tunnel-service.ts"
if ((relay_ported)); then
  rg -qF -- 'readonly TUNNEL_ACCOUNTS?: string;' "${tunnel_control}" ||
    fail "${tunnel_control} no longer reads the pool from TUNNEL_ACCOUNTS, the secret ${workflow} installs"
fi
rg -qF -- 'HOSTED_TUNNEL_ACCOUNTS: ${{ secrets.HOSTED_TUNNEL_ACCOUNTS }}' "${workflow}" ||
  fail "${workflow} must read the pool from the GitHub secret HOSTED_TUNNEL_ACCOUNTS"
# By NAME, not by `--config`: the job that holds the Cloudflare token has no checkout (scripts/validate/release-guards.sh),
# so there is no configuration file beside it to read.
worker_name="ferretry-hosted-relay"
if ((relay_ported)); then
  [[ "$(jq -r '.name' "${hosted_config}")" == "${worker_name}" ]] ||
    fail "${hosted_config} no longer names the Worker ${worker_name}, which ${workflow} puts TUNNEL_ACCOUNTS on by name"
fi
rg -qF -- "wrangler secret put TUNNEL_ACCOUNTS --name ${worker_name}" "${workflow}" ||
  fail "${workflow} must reinstall TUNNEL_ACCOUNTS without a deploy (operation: tunnel-accounts), by the Worker's name"
rg -qF -- "inputs.operation == 'tunnel-accounts'" "${workflow}" ||
  fail "${workflow} must run the tunnel-accounts job only for that operation"
if rg -q -- '(--arg|--argjson|echo|curl)[^|]*\$\{?HOSTED_TUNNEL_ACCOUNTS' "${workflow}"; then
  fail "${workflow} passes the tunnel pool as an argument or prints it; read it from the environment"
fi
if ((relay_ported)); then
  tunnel_status_path="$(rg -o "TUNNEL_OPERATOR_STATUS_PATH = '[^']*'" "${tunnel_contract}" | sed "s/.*'\\(.*\\)'/\\1/")"
  [[ -n ${tunnel_status_path} ]] || fail "${tunnel_contract} no longer declares TUNNEL_OPERATOR_STATUS_PATH"
  rg -qF -- "${tunnel_status_path}" "${workflow}" ||
    fail "${workflow} does not address ${tunnel_status_path}, the route TUNNEL_OPERATOR_STATUS_PATH declares"
else
  pending+=("the tunnel pool's Worker side (${tunnel_control}, ${tunnel_contract})")
fi

# The deploy's secrets file, proved by running the exact program the workflow runs: a set pool rides
# along as a string, and an unset one adds nothing, so the Worker keeps the pool it already holds.
# shellcheck disable=SC2016 # jq variables and jq's env, not shell expansions
secrets_program='{RELAY_OPERATOR_TOKEN: $token} + (if (env.HOSTED_TUNNEL_ACCOUNTS // "") == "" then {} else {TUNNEL_ACCOUNTS: env.HOSTED_TUNNEL_ACCOUNTS} end)'
rg -qF -- "${secrets_program}" "${workflow}" ||
  fail "${workflow} no longer builds the deploy secrets file with the program this gate checks"
with_pool="$(HOSTED_TUNNEL_ACCOUNTS='[{"name":"pool-1"}]' jq -cn --arg token t "${secrets_program}")"
[[ ${with_pool} == '{"RELAY_OPERATOR_TOKEN":"t","TUNNEL_ACCOUNTS":"[{\"name\":\"pool-1\"}]"}' ]] ||
  fail "the deploy secrets file does not carry a set tunnel pool as the TUNNEL_ACCOUNTS string"
without_pool="$(env -u HOSTED_TUNNEL_ACCOUNTS jq -cn --arg token t "${secrets_program}")"
[[ ${without_pool} == '{"RELAY_OPERATOR_TOKEN":"t"}' ]] ||
  fail "the deploy secrets file must leave TUNNEL_ACCOUNTS out when the pool secret is unset"

# ─── a Worker configuration carries nothing that runs or reads anything at deploy time ───────
#
# The token job of a hosted-Worker workflow publishes a configuration handed over by `build`, which ran the pushed
# commit's code, so the token job checks that configuration against an allow-list of keys (the workflow's
# `HANDOFF_CONFIG_KEYS`, which scripts/validate/release-guards.sh pins) and names the Worker it may publish to. The
# repository's own configurations must therefore already sit inside it: a `build` command, `data_blobs`,
# `wasm_modules` or `text_blobs` (which read any path of the deploying machine) is never an acceptable key, and a
# configuration outside the list would make every deploy refuse. The workflow's pinned Worker name is the configuration's.
# shellcheck disable=SC2016 # jq variables, not shell expansions
assert_handoff_config() {
  local config="$1" wf="$2" what="$3" allowed name
  # The workflow's value is a JSON array held in a YAML string.
  allowed="$(yq -o=json '.env.HANDOFF_CONFIG_KEYS' "${wf}" | jq -c 'fromjson? // empty' 2>/dev/null || true)"
  [[ -n ${allowed} ]] || fail "${wf} no longer declares env.HANDOFF_CONFIG_KEYS, the keys a handed-over configuration may carry"
  if jq -e '[.[] | select(. == "build" or . == "data_blobs" or . == "wasm_modules" or . == "text_blobs")] | length > 0' <<<"${allowed}" >/dev/null; then
    fail "${wf}: HANDOFF_CONFIG_KEYS must not allow build, data_blobs, wasm_modules or text_blobs"
  fi
  jq -e --argjson allowed "${allowed}" '(keys - $allowed) == []' "${config}" >/dev/null 2>&1 ||
    fail "${config}: carries a key outside ${wf}'s HANDOFF_CONFIG_KEYS (${allowed}); a build command or a blob key would run or read at deploy time"
  if jq -e 'has("build") or has("data_blobs") or has("wasm_modules") or has("text_blobs")' "${config}" >/dev/null 2>&1; then
    fail "${config}: must carry no build, data_blobs, wasm_modules or text_blobs key (${what})"
  fi
  name="$(jq -r '.name' "${config}")"
  rg -qF -- "--arg name ${name} " "${wf}" ||
    fail "${wf} must pin the handed-over configuration's name to ${name}, the Worker ${config} deploys"
}
if ((relay_ported)); then
  assert_handoff_config "${hosted_config}" "${workflow}" 'the hosted relay'
fi
if ((link_store_ported)); then
  assert_handoff_config "${link_store_dir}/wrangler.link-store.hosted.json" ".github/workflows/link-store-hosted.yaml" 'the hosted link store'
fi
# The self-hosted configurations (JSONC, so searched rather than parsed) are an operator's own, but the same keys have no
# business in a configuration this repository ships.
for jsonc in "${byo_config}" "${link_store_dir}/wrangler.link-store.jsonc"; do
  [[ -f ${jsonc} ]] || continue
  if rg -q '^\s*"(build|data_blobs|wasm_modules|text_blobs)"\s*:' "${jsonc}"; then
    fail "${jsonc}: must carry no build, data_blobs, wasm_modules or text_blobs key"
  fi
done

# ─── both ends must read the SAME advertisement, from the same path ───────────────────────────
#
# A session crosses a relay only if BOTH ends are on it: the Worker serves the advertisement, and the
# browser and the daemon each read it. In 4.x this held `packages/pwa/.../hosted-relay.ts` and
# `packages/daemon/src/lib/relay/discovery.ts` to the path the Worker serves; in 5.0 both readers are the
# Connections plugin's (its app and daemon halves), and the check returns with that port.
pending+=("both ends reading the advertisement from HOSTED_RELAY_PUBLIC_PATH (the Connections app and daemon halves)")

# ─── every build route must carry the same directory to ask ───────────────────────────────────
#
# The Nix defect existed because GoReleaser supplied a per-build daemon define while Nix did not. The
# directory is ONE source constant, compiled into both ends by every build route. The runtime variable
# remains an override; no release-only define may return.
release_compile="scripts/release/compile.sh"
origin_script="scripts/ci/relay-directory-origin.sh"
origin='https://ferretry-hosted-relay.kirinnee97.workers.dev'

if ((relay_ported)); then
  [[ "$("${origin_script}" 2>/dev/null)" == "${origin}" ]] ||
    fail "exactly one module must export HOSTED_RELAY_DIRECTORY_ORIGIN = '${origin}' (${origin_script})"
else
  pending+=("the one HOSTED_RELAY_DIRECTORY_ORIGIN source constant (the Connections contract)")
fi
rg -qF -- 'compiled source default' "${origin_script}" ||
  fail "${origin_script} must report the source default instead of resolving a per-build value"
if rg -qF -- '__FY_RELAY_DIRECTORY__' "${release_compile}"; then
  fail "${release_compile} must not apply a release-only relay directory define"
fi
if rg -qF -- 'FY_RELAY_DIRECTORY_ORIGIN' ".github/workflows/cd.yaml"; then
  fail ".github/workflows/cd.yaml must not export a release-only relay directory origin"
fi

# ─── the strict configuration document, proved by running the real projections ────────────────

# These three strings are the jq programs the workflow executes. They are asserted to be present in
# the workflow and then run here, so the gate cannot drift from the thing it is gating.
# `$relay_url` is a jq variable bound by `--arg`, not a shell one, and this string has to stay
# byte-identical to what the workflow runs or the comparison below is worthless. Escaping it is not
# an option: shfmt normalises the escaped form straight back to these single quotes.
# shellcheck disable=SC2016
seed_projection='.configuration | {version, relayUrl: $relay_url, limits}'
disable_projection='.configuration | {version, relayUrl: null, limits}'
metrics_projection='{configured, configuration, global, observedAt, daemonCount: (.daemons | length)}'

# Initial seed and enable share one program; disable is its own.
enable_count="$(rg -cF -- "${seed_projection}" "${workflow}" || true)"
[[ ${enable_count} -ge 2 ]] ||
  fail "${workflow} must project {version, relayUrl, limits} for both the initial seed and enable"
rg -qF -- "${disable_projection}" "${workflow}" ||
  fail "${workflow} must project {version, relayUrl, limits} for disable"

# The shape that shipped broken: PUTting the stored document straight back, `updatedAt` included.
if rg -qF -- '.configuration | .relayUrl =' "${workflow}"; then
  fail "${workflow} echoes the GET document back as the PUT body; the strict endpoint rejects updatedAt"
fi

# What `GET /v1/operator/config` actually answers: the stored document, which carries the
# server-owned `updatedAt` the strict input schema refuses.
stored_response='{
  "configured": true,
  "configuration": {
    "version": 1,
    "relayUrl": "https://old.example",
    "limits": {"maxConcurrentConnectionsPerDaemon": 16, "maxTrackedDaemons": 10000},
    "updatedAt": 1785000000000
  }
}'
expected_keys='["limits","relayUrl","version"]'

assert_body() { # projected-body, expected-relayUrl-json, label
  [[ "$(jq -c 'keys' <<<"$1")" == "${expected_keys}" ]] ||
    fail "the ${3} projection no longer produces exactly {version, relayUrl, limits}"
  [[ "$(jq -c '.relayUrl' <<<"$1")" == "$2" ]] || fail "the ${3} projection set the wrong relayUrl"
  # Dropping the operator's ceilings would reset every limit to the schema default on the next write.
  [[ "$(jq -c '.limits.maxTrackedDaemons' <<<"$1")" == '10000' ]] ||
    fail "the ${3} projection dropped the operator's configured limits"
}

assert_body "$(jq -c --arg relay_url 'https://relay.example' "${seed_projection}" <<<"${stored_response}")" \
  '"https://relay.example"' 'seed/enable'
assert_body "$(jq -c "${disable_projection}" <<<"${stored_response}")" 'null' 'disable'

# ─── the metrics summary must not publish the fingerprint inventory ───────────────────────────

rg -qF -- "${metrics_projection}" "${workflow}" ||
  fail "${workflow} must summarise operator metrics rather than printing every daemon row"

metrics_response='{
  "configured": true,
  "configuration": {"version": 1, "relayUrl": "https://relay.example", "limits": {}, "updatedAt": 1},
  "global": {"requestCount": 9, "bytesRelayed": 123, "trackedDaemons": 2},
  "daemons": [
    {"daemonId": "fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bytesRelayed": 100},
    {"daemonId": "fy_daemon_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "bytesRelayed": 23}
  ],
  "observedAt": 1785000200000
}'
metrics_summary="$(jq -c "${metrics_projection}" <<<"${metrics_response}")"
# A fingerprint is public one at a time; the whole list of them is the hosted user base, and a
# public repository's Actions log is readable by anyone.
if rg -qF -- 'fy_daemon_' <<<"${metrics_summary}"; then
  fail "the metrics projection prints daemon fingerprints into the Actions log"
fi
[[ "$(jq -c '.daemonCount' <<<"${metrics_summary}")" == '2' ]] ||
  fail "the metrics projection must still report how many daemons are tracked"
[[ "$(jq -c '.global.bytesRelayed' <<<"${metrics_summary}")" == '123' ]] ||
  fail "the metrics projection must still report the account-wide meter"

# ─── the link store: manual-only deploy, three SQLite classes, one operator route ─────────────

ls_hosted_config="${link_store_dir}/wrangler.link-store.hosted.json"
ls_byo_config="${link_store_dir}/wrangler.link-store.jsonc"
ls_workflow=".github/workflows/link-store-hosted.yaml"
ls_worker="${link_store_dir}/src/adapters/link-store-worker.ts"
ls_contract="${link_store_dir}/src/lib/link-store.ts"

if ((link_store_ported)); then
  jq -e '.vars.LINK_STORE_MODE == "hosted" and (.vars | has("LINK_STORE_DAEMON_IDS") | not)' "${ls_hosted_config}" >/dev/null 2>&1 ||
    fail "${ls_hosted_config}: must be LINK_STORE_MODE hosted and carry no LINK_STORE_DAEMON_IDS"
  jq -e '.workers_dev == false and .main == "src/adapters/link-store-worker.ts"' "${ls_hosted_config}" >/dev/null 2>&1 ||
    fail "${ls_hosted_config}: workers_dev must be false and main the link-store Worker entry"
  jq -e '
  ([.durable_objects.bindings[] | {name, class_name}] | sort_by(.name)) == [
    {name: "LINK_BUNDLE", class_name: "LinkBundleDurableObject"},
    {name: "LINK_OWNER", class_name: "LinkOwnerDurableObject"},
    {name: "LINK_STORE_CONTROL", class_name: "LinkStoreControlDurableObject"}
  ] and
  ([.migrations[].new_sqlite_classes // []] | flatten | sort)
    == ["LinkBundleDurableObject", "LinkOwnerDurableObject", "LinkStoreControlDurableObject"] and
  ([.migrations[] | keys[]] | index("new_classes") | not)
' "${ls_hosted_config}" >/dev/null 2>&1 ||
    fail "${ls_hosted_config}: bind exactly the three link-store classes and declare them as new_sqlite_classes"
  if rg -q '"rate_limit|ratelimits|unsafe' "${ls_hosted_config}"; then
    fail "${ls_hosted_config}: per-IP limits are a control-object bucket so they stay operator-configurable; add no rate-limit binding"
  fi
  for class_name in LinkBundleDurableObject LinkOwnerDurableObject LinkStoreControlDurableObject; do
    rg -q "\b${class_name}\b" "${ls_worker}" ||
      fail "${ls_worker} does not export ${class_name}, which ${ls_hosted_config} deploys"
    rg -q "\b${class_name}\b" "${ls_byo_config}" ||
      fail "${ls_byo_config} does not deploy ${class_name}"
  done
  rg -q '"LINK_STORE_DAEMON_IDS"' "${ls_byo_config}" ||
    fail "${ls_byo_config} must keep LINK_STORE_DAEMON_IDS; it is the whole upload access control of a self-hosted store"
  rg -q '"LINK_STORE_MODE": "self-hosted"' "${ls_byo_config}" ||
    fail "${ls_byo_config} must say LINK_STORE_MODE self-hosted"
else
  pending+=("the link-store Worker configuration and classes (${link_store_dir})")
fi

# A deploy restarts the store, so the workflow runs only when an operator starts it: no push, schedule
# or workflow_run trigger, ever.
[[ "$(yq -o=json '.on' "${ls_workflow}" | jq -c 'if type == "object" then keys else [.] end')" == '["workflow_dispatch"]' ]] ||
  fail "${ls_workflow} must trigger on workflow_dispatch and nothing else"
rg -qF -- '--config wrangler.link-store.hosted.json' "${ls_workflow}" ||
  fail "${ls_workflow} must deploy against ${ls_hosted_config}"
rg -qF -- "inputs.confirm_deploy == true" "${ls_workflow}" ||
  fail "${ls_workflow} must require confirm_deploy before it publishes"
mask_count="$(rg -cF -- '::add-mask::$operator_token' "${ls_workflow}" || true)"
[[ ${mask_count} -ge 2 ]] ||
  fail "${ls_workflow} must mask the derived operator bearer in both the deploy and control jobs"
if ((link_store_ported)); then
  ls_operator_path="$(rg -o "LINK_STORE_OPERATOR_PATH = '[^']*'" "${ls_contract}" | sed "s/.*'\\(.*\\)'/\\1/" | head -n 1)"
  [[ -n ${ls_operator_path} ]] || fail "${ls_contract} no longer declares LINK_STORE_OPERATOR_PATH"
  rg -qF -- "${ls_operator_path}" "${ls_workflow}" ||
    fail "${ls_workflow} does not address ${ls_operator_path}, the route LINK_STORE_OPERATOR_PATH declares"
else
  pending+=("the link-store operator route (${ls_contract})")
fi
rg -qF -- 'wrangler deploy --dry-run --config wrangler.link-store.jsonc' "${ci_build}" ||
  fail "${ci_build} must compile the self-hosted link-store configuration"
rg -qF -- 'wrangler deploy --dry-run --config wrangler.link-store.hosted.json' "${ci_build}" ||
  fail "${ci_build} must compile the hosted link-store configuration"

# ─── what a contract merge can do to the hosted Worker ────────────────────────────────────────
#
# A DEPLOY DROPS EVERY LIVE SESSION, and the fingerprint skip (scripts/ci/relay-bundle-fingerprint.sh) only
# helps if unrelated code stays out of the bundle. In 4.x the Worker imported three names from
# `@ferretry/protocol`, which therefore had to declare "sideEffects": false; in 5.0 every workspace package
# a Worker can import declares it, so the same rule is held over all of them.
for manifest in packages/*/package.json packages/core/*/package.json packages/plugins/*/package.json; do
  [[ -f ${manifest} ]] || continue
  [[ ${manifest} == packages/cli/package.json || ${manifest} == packages/app/package.json ]] && continue
  jq -e '.sideEffects == false' "${manifest}" >/dev/null 2>&1 ||
    fail "${manifest} must declare \"sideEffects\": false, or every change to it can redeploy the hosted relay"
done

if [[ ${#pending[@]} -gt 0 ]]; then
  echo "⏳ PENDING until the Worker ports land (not checked):"
  printf '   - %s\n' "${pending[@]}"
fi
echo "✅ Hosted relay deploy workflow, build routes and control-plane projections agree"
