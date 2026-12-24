#!/usr/bin/env bash
set -euo pipefail

# Rename the product and/or the CLI binary in one shot (two-name model).
#   PRODUCT name — root package.json `name` (repo, goreleaser project_name, cask, tap, installer repo)
#   BINARY  name — `bin` key in packages/cli/package.json (binary, archives, entry file, cask binary stanza)
# This script rewrites those sources plus the few static files that cannot derive them,
# then reports any leftovers.
#
# The GitHub owner/repo slug is a third fact with its own command: scripts/local/move-repo.sh (run it first
# when the repo name changes with the product).
#
# Usage: scripts/local/rename.sh [--product <name>] [--bin <name>]

new_product=""
new_bin=""
while [ "$#" -gt 0 ]; do
  case "$1" in
  --product)
    new_product="${2:-}"
    shift 2
    ;;
  --bin)
    new_bin="${2:-}"
    shift 2
    ;;
  *)
    echo "❌ usage: $0 [--product <name>] [--bin <name>]" >&2
    exit 2
    ;;
  esac
done
[ -z "${new_product}" ] && [ -z "${new_bin}" ] && echo "❌ usage: $0 [--product <name>] [--bin <name>]" >&2 && exit 2
for value in ${new_product:+"${new_product}"} ${new_bin:+"${new_bin}"}; do
  [[ ${value} =~ ^[a-z][a-z0-9-]*$ ]] || {
    echo "❌ names must match ^[a-z][a-z0-9-]*$ (CLI-friendly, lowercase), got '${value}'" >&2
    exit 2
  }
done

root_dir="$(git rev-parse --show-toplevel)"
cd "${root_dir}"

old_product="$(jq -r '.name' package.json)"
old_bin="$(jq -r '.bin | to_entries[0].key' packages/cli/package.json)"
[ -z "${old_bin}" ] || [ "${old_bin}" = "null" ] && echo "❌ no .bin entry in packages/cli/package.json" >&2 && exit 1

# The static files that carry either name; sed rewrites are word-bounded so short binary
# names cannot clobber substrings.
static_files=(
  ".goreleaser.yaml"
  "go.mod"
  "scripts/release/install.sh"
  "scripts/release/fury.sh"
  "INSTALLATION.md"
  "README.md"
  "CLAUDE.md"
)

# The repository (`github:<owner>/<repo>` in the root package.json) is its own fact, moved by move-repo.sh: a product
# rename must leave every spelling of it alone, or the cask, the installer and the release config stop agreeing with
# the manifest. Each spelling is parked behind a marker while the word rewrite runs, then put back: the slug as an
# address, and GoReleaser's `owner:` line followed by its repository `name:`.
repository_slug="$(jq -r '.repository // empty' package.json | sed -n 's/^github://p')"
repository_name="${repository_slug#*/}"
park_repository() {
  [ -n "${repository_slug}" ] || return 0
  SLUG="${repository_slug}" REPO="${repository_name}" perl -0pi -e '
    s{(?<![A-Za-z0-9_.-])\Q$ENV{SLUG}\E(?![A-Za-z0-9_-])}{__FY_REPOSITORY_SLUG__}g;
    s{^(\s+owner: [^\n]+\n\s+name: )\Q$ENV{REPO}\E$}{$1__FY_REPOSITORY_NAME__}mg;
  ' "$1"
}
restore_repository() {
  [ -n "${repository_slug}" ] || return 0
  SLUG="${repository_slug}" REPO="${repository_name}" perl -0pi -e '
    s{__FY_REPOSITORY_SLUG__}{$ENV{SLUG}}g;
    s{__FY_REPOSITORY_NAME__}{$ENV{REPO}}g;
  ' "$1"
}

rewrite() {
  local old="$1" new="$2" file
  for file in "${static_files[@]}" Casks/*.rb; do
    [ -f "${file}" ] || continue
    park_repository "${file}"
    sed -i "s/\b${old}\b/${new}/g" "${file}"
    restore_repository "${file}"
  done
}

if [ -n "${new_product}" ] && [ "${new_product}" != "${old_product}" ]; then
  echo "🔁 product: '${old_product}' -> '${new_product}'"
  jq --arg new "${new_product}" '.name = $new' package.json >package.json.tmp
  mv package.json.tmp package.json
  for package_manifest in packages/*/package.json; do
    [ "${package_manifest}" = "packages/cli/package.json" ] && continue
    package_dir="$(basename "$(dirname "${package_manifest}")")"
    scoped_name="@${new_product}/${package_dir}"
    jq --arg new "${scoped_name}" '.name = $new' "${package_manifest}" >"${package_manifest}.tmp"
    mv "${package_manifest}.tmp" "${package_manifest}"
  done
  git mv "Casks/${old_product}.rb" "Casks/${new_product}.rb"
  # The casks of one major (`<product>@4`, `<product>@5`) carry the product name too: the cask contract looks for them by it.
  for major_cask in "Casks/${old_product}@"*.rb; do
    [ -f "${major_cask}" ] || continue
    git mv "${major_cask}" "Casks/${new_product}@${major_cask##*@}"
  done
  # Scoped workspace references (`@<product>/<pkg>` in dependency maps, imports, and configs)
  # carry the product name too, so they must move with it or a rename leaves stale specifiers.
  # One sed over the whole list, not one process per file: a checkout names thousands of them.
  (git grep -lz --fixed-strings "@${old_product}/" -- . 2>/dev/null || true) |
    xargs -0 -r sed -i "s|@${old_product}/|@${new_product}/|g"
  rewrite "${old_product}" "${new_product}"
fi

if [ -n "${new_bin}" ] && [ "${new_bin}" != "${old_bin}" ]; then
  echo "🔁 binary: '${old_bin}' -> '${new_bin}'"
  entry_old="$(jq -r '.bin | to_entries[0].value' packages/cli/package.json)"
  entry_new="bin/${new_bin}.ts"
  jq --arg new "${new_bin}" --arg entry "${entry_new}" \
    '.name = $new | .bin = { ($new): $entry }' \
    packages/cli/package.json >packages/cli/package.json.tmp
  mv packages/cli/package.json.tmp packages/cli/package.json
  git mv "packages/cli/${entry_old}" "packages/cli/${entry_new}"
  # Every tracked reference to the moved entry file — an import with or without `.ts` (single-quoted,
  # as the formatter writes them), a Nix build entry, a doc naming the composition root — must move
  # with it, or a test or a build reads a path that is gone. Bounded by the extension or the closing
  # quote, so a Nix output path (`/bin/<old>"`), `bin/<old>-<account>` wrappers and other names that
  # merely start with the binary are left alone. The changelog records history.
  (git grep -lzE "bin/${old_bin}(\.ts|')" -- . ':!CHANGELOG.md' 2>/dev/null || true) |
    xargs -0 -r sed -i -E "s#bin/${old_bin}(\.ts|')#bin/${new_bin}\1#g"
  rewrite "${old_bin}" "${new_bin}"
  # Release archives are named `<bin>_<os>_<arch>`, and `_` is a word character, so the word-bounded
  # rewrite above cannot see them. Only the archive shapes move: `<bin>_` also prefixes wire ids
  # such as `fy_daemon_…`, which are a protocol format rather than the binary's name.
  for file in "${static_files[@]}" Casks/*.rb; do
    [ -f "${file}" ] && sed -i -E "s/\b${old_bin}_(\{\{|<os>_|darwin_|linux_)/${new_bin}_\1/g" "${file}"
  done
fi

# Refresh the lockfile so the workspace package names match. Run from a package directory so Bun
# resolves the intended monorepo rather than treating an enclosing checkout as the package root.
bun install --cwd packages/cli --lockfile-only

echo ""
for old in "${old_product}" "${old_bin}"; do
  echo "🔎 leftover occurrences of '${old}' (fix by hand if any matter):"
  rg -n --hidden -g '!.git' -g '!node_modules' "\b${old}\b" || echo "  (none)"
done

echo ""
echo "📝 remaining manual steps:"
echo "  - rename the repo directory / GitHub repo itself (product renames)"
echo "  - re-run: task setup && task lint && task test"
echo "✅ rename complete"
