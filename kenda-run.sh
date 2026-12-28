#!/usr/bin/env bash
echo PATCH; echo ENDPATCH
nix path-info '.#packages.x86_64-linux.bunDeps' >/dev/null 2>&1; echo "THERE_BEFORE=$? (0 = it was, 1 = built now)"
nix build '.#packages.x86_64-linux.bunDeps' --no-link -L >/tmp/kn.$$ 2>&1; echo "NIXDEPS=$?"; tail -4 /tmp/kn.$$ | cut -c1-300
nix path-info '.#packages.x86_64-linux.bunDeps'; nix eval --json '.#packages.x86_64-linux.bunDeps' --apply 'drv: { digest = drv.installDigest; recorded = drv.recordedHash; }' 2>/dev/null; echo
./scripts/validate/bun-deps-hash.sh; echo HASH=$?
