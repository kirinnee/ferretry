#!/usr/bin/env bash
set -euo pipefail

# THE 5.0 CHECKS (docs/design/redesign.md §7.9): context-imports, contract-graph, plugin-graph, core-closed,
# manifest-match, ports-pending, banned-globals, host-files, registries-fresh, guarantees, no-compat and the
# rest, run over one shared model by the SDK slice's entry, `bun scripts/gen/check.ts` (the same script `fy
# check` calls). One hook runs them all so a check the SDK adds is wired the moment it is in that entry,
# without a second inventory here. Exits 1 on any finding; a missing entry fails loudly.

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

# The pinned Bun (nix/bun.nix, its one owner) is the only Bun these checks load under: an older one (the 1.3.13
# a bare shell or profile resolves) cannot import the plugin manifests that map `durian-hypermedia` to its
# `.d.ts`, and fails manifest-match with "Export named 'check' not found in module .../durian-hypermedia.d.ts". That
# error names a dist that is never built here (app/vite-durian.ts), so it sends builders to SKIP; say the real cause.
pinned_bun="$(sed -n 's/^[[:space:]]*version = "\([^"]*\)";.*/\1/p' nix/bun.nix | head -n 1)"
actual_bun="$(bun --version)"
if [ -n "${pinned_bun}" ] && [ "${actual_bun}" != "${pinned_bun}" ]; then
  echo "❌ bun ${actual_bun} is not the pinned ${pinned_bun} (nix/bun.nix); run this under the pinned shell: direnv exec . pre-commit run a-rebuild-checks --all-files" >&2
  exit 1
fi

./scripts/local/gen.sh
# This hook runs no tests, so it proves a guarantee test EXISTS; the test tiers' reports prove it PASSES
# (`bun scripts/gen/check.ts guarantees --results coverage/unit`).
exec bun scripts/gen/check.ts --existence-only "$@"
