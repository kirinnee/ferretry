#!/usr/bin/env bash
# shellcheck disable=SC2329,SC1091 # its functions are called by the .envrc it reads
# A stand-in for direnv with the behaviour the rows need (status, export bash, watch-print, allow, deny): the yes is a file named by the
# hash of path and content, a list of trusted folders allows with no such file, a kept load says nothing while no watched file changed.
set -u
data=$HOME/.local/share/direnv
echo "${1-}" >>"$HOME/direnv.starts"
rc=$PWD
while [ -n "$rc" ] && [ ! -f "$rc/.envrc" ]; do rc=${rc%/*}; done
[ -n "$rc" ] || {
  [ "${1-}" = status ] && echo 'No .envrc or .env found'
  exit 0
}
way=$data/allow/$({
  printf '%s\n' "$rc/.envrc"
  cat "$rc/.envrc" 2>/dev/null
} | sha256sum | cut -d' ' -f1)
allowed() {
  [ -f "$way" ] && return 0
  local p
  while IFS= read -r p; do case $rc/ in "$p"/*) return 0 ;; esac done < <(cat "$HOME/trusted" 2>/dev/null)
  return 1
}
stamp() { stat -c '%Y.%y %n' "$1" 2>/dev/null || printf 'gone %s\n' "$1"; }
case ${1-} in
allow)
  mkdir -p "$data/allow"
  printf '%s\n' "$rc/.envrc" >"$way"
  ;;
deny) [ ! -f "$way" ] || unlink "$way" ;;
status)
  echo "Found RC path $rc/.envrc"
  if allowed; then echo 'Found RC allowed 0'; else echo 'Found RC allowed 1'; fi
  echo "Found RC allowPath $way"
  ;;
watch-print) printf '%s' "${DIRENV_WATCHES-}" | base64 -d | sed 's/^[^/]*//' ;;
export)
  [ -r "$rc/.envrc" ] || exit 1
  allowed || {
    echo "export DIRENV_DIR='-$rc';"
    exit 1
  }
  if [ -n "${DIRENV_WATCHES-}" ]; then
    same=1
    while IFS= read -r l; do [ "$(stamp "/${l#*/}")" = "$l" ] || same=; done <<<"$(printf '%s' "$DIRENV_WATCHES" | base64 -d)"
    [ -z "$same" ] || exit 0
  fi
  unset DIRENV_DIR DIRENV_FILE DIRENV_WATCHES DIRENV_DIFF
  out=$(mktemp "$HOME/dump.XXXXXX")
  (
    cd "$rc" || exit 1
    watched="$rc/.envrc"
    PATH_add() { PATH=$PWD/$1:$PATH; }
    watch_file() { watched="$watched"$'\n'"$PWD/$1"; }
    set -e
    . ./.envrc >&2
    set +e
    builtin compgen -e | while IFS= read -r x; do case $x in [!A-Za-z_]* | *[!A-Za-z0-9_]*) ;; *) printf 'export %s=%q;\n' "$x" "${!x}" ;; esac done
    list=$(while IFS= read -r x; do stamp "$x"; done <<<"$watched" | base64 -w0)
    printf "export DIRENV_DIR=%q; export DIRENV_FILE=%q; export DIRENV_WATCHES=%q; export DIRENV_DIFF=note;\n" "-$rc" "$rc/.envrc" "$list"
  ) >"$out" || {
    s=$?
    unlink "$out"
    exit "$s"
  }
  cat "$out"
  unlink "$out"
  ;;
esac
