#!/usr/bin/env bash
# THROWAWAY (never merged, never pushed as a product branch): two more 5.0.1 release sets for one real update run, packed and signed with
# the same throwaway key as the first build (on the same server). Only this checkout's trusted-key list is patched, so the signer accepts it.
set -euo pipefail
R=/home/kirin/ug-real
cd "$(git rev-parse --show-toplevel)"
echo "server: $(hostname) head: $(git rev-parse HEAD)"
[ -f "$R/key.pem" ] && [ -x "$R/b5.0.1/fyd" ] || { echo "no first build here"; exit 1; }
pub="$(openssl pkey -in "$R/key.pem" -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
sed -i -e "s#^export const DAEMON_RELEASE_KEYS: readonly string\[\] = \[\];#export const DAEMON_RELEASE_KEYS: readonly string[] = ['$pub'];#" packages/plugins/updates/contract/keys.ts
grep -q "'$pub'" packages/plugins/updates/contract/keys.ts
pack() { # <outdir> <distdir>
  local out="$1" dist="$2" tmp
  rm -rf "$dist"; mkdir -p "$dist"; tmp="$(mktemp -d)"
  cp "$out/fy" "$out/fyd" "$tmp/"
  tar -czf "$dist/fy_linux_amd64.tar.gz" -C "$tmp" fy fyd
  (cd "$dist" && sha256sum fy_linux_amd64.tar.gz > checksums.txt)
  ./scripts/ci/sign-daemon-release.sh "$dist" < "$R/key.pem"
  rm -rf "$tmp"
}
BUN=/nix/store/4bs658l1lbypg0bilvk49jq1822izf1z-bun-1.4.4/bin/bun
# 1. a 5.0.1 that is a real build to ask its version and to probe, and ends at once as the service's daemon, touching nothing
mkdir -p "$R/b5.0.1-broken"; cp "$R/b5.0.1/fy" "$R/b5.0.1-broken/fy"
cat > "$R/b5.0.1-broken/fyd" <<'WRAP'
#!/bin/sh
case "${1:-}" in --version|-v|version) exec /home/kirin/ug-real/b5.0.1/fyd "$@";; esac
if [ "${FY_UPDATE_CHECK:-}" = off ]; then exec /home/kirin/ug-real/b5.0.1/fyd "$@"; fi
exit 1
WRAP
chmod 755 "$R/b5.0.1-broken/fyd"; pack "$R/b5.0.1-broken" "$R/dist-5.0.1-broken"
# 2. a 5.0.1 that, as the service's daemon, adds a table to a database of the home and then never reports
mkdir -p "$R/b5.0.1-table"; cp "$R/b5.0.1/fy" "$R/b5.0.1-table/fy"
cat > "$R/b5.0.1-table/fyd" <<WRAP
#!/bin/sh
case "\${1:-}" in --version|-v|version) exec /home/kirin/ug-real/b5.0.1/fyd "\$@";; esac
if [ "\${FY_UPDATE_CHECK:-}" = off ]; then exec /home/kirin/ug-real/b5.0.1/fyd "\$@"; fi
DB=\$(find "\$FY_HOME/state" -name '*.sqlite' -not -path '*/updates/*' | sort | head -1)
echo "table build: changing \$DB" >> "\$FY_HOME/logs/table-build.log"
UGDB="\$DB" $BUN -e "import {Database} from 'bun:sqlite'; const d=new Database(process.env.UGDB); d.run('CREATE TABLE IF NOT EXISTS ug_new_table (a INTEGER)'); d.close()" >> "\$FY_HOME/logs/table-build.log" 2>&1
exec sleep 600
WRAP
chmod 755 "$R/b5.0.1-table/fyd"; pack "$R/b5.0.1-table" "$R/dist-5.0.1-table"
cat "$R/b5.0.1-table/fyd" | head -9 | tail -5
ls -la "$R/dist-5.0.1-broken" "$R/dist-5.0.1-table" | head -14
