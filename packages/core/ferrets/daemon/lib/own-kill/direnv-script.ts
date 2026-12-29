/**
 * Ferretry's own `direnv` for a ferret (docs/project-tools.md): the yes to a folder's `.envrc` is the PERSON'S, because every ferret's
 * commands, and the person's own terminal, then run that file by themselves. The words that give such a yes are refused with one
 * sentence (`edit` gives one when the file is saved, so it is refused always); everything else goes to the real direnv unchanged.
 *
 * ONE YES PASSES: `allow` (`permit`, `grant`) in a LINKED WORKTREE whose `.envrc` is letter for letter the one of the repository's main
 * checkout, and that one is allowed now. direnv ties a yes to the folder, so a new worktree has none; it is the same yes to the same words,
 * and work in a fresh worktree does not stand still. In any doubt (no git, no main checkout, another word) it is refused.
 *
 * It stops accidents, not intent, like the `pkill` beside it: the real program by its path still works. It stands in the folder only
 * where the daemon found a real direnv, so a computer without one never seems to have it.
 */
export const OWN_DIRENV_NAME = 'direnv';

/** The text of the file. It looks for the real program on `PATH`, past its own folder, each time (one installed or moved later is found). */
export function ownDirenvScript(): string {
  return String.raw`#!/bin/sh
# Written by Ferretry for this ferret: direnv, but only the person says yes to a folder.
here=@{0%/*}
real=
old=$IFS
IFS=:
set -f
for d in $PATH; do
  [ -n "$d" ] && [ "$d" != "$here" ] || continue
  if [ -f "$d/direnv" ] && [ -x "$d/direnv" ]; then real=$d/direnv; break; fi
done
IFS=$old
[ -n "$real" ] || { echo "direnv: command not found" >&2; exit 127; }

refuse() {
  echo "ferretry: direnv $word is the person's to run$1: it lets this folder's .envrc run by itself for every ferret and in their own terminal. Ask them to run it in a terminal of their own." >&2
  exit 1
}
# the folder whose .envrc is meant, as direnv finds it: the word given (a folder or the file itself), or the nearest one upwards
folder_of() {
  case @{1:-.} in
    */.envrc) f=@{1%/.envrc} ;;
    .envrc) f=. ;;
    *) f=@{1:-.} ;;
  esac
  f=$(cd -- "@{f:-/}" 2>/dev/null && pwd -P) || return 1
  if [ $# -eq 0 ]; then while [ -n "$f" ] && [ ! -f "$f/.envrc" ]; do f=@{f%/*}; done; fi
  [ -n "$f" ] && [ -f "$f/.envrc" ]
}
allowed() { # $1 folder: its .envrc has a yes of its own now (a list of trusted folders is none)
  yes=; way=; rc=
  while IFS= read -r l; do
    case $l in
      'Found RC path '*) rc=@{l#Found RC path } ;;
      'Found RC allowed 0'|'Found RC allowed true') yes=1 ;;
      'Found RC allowPath '*) way=@{l#Found RC allowPath } ;;
    esac
  done <<END
$(cd -- "$1" 2>/dev/null && env -u DIRENV_DIR -u DIRENV_FILE -u DIRENV_WATCHES -u DIRENV_DIFF "$real" status 2>/dev/null </dev/null)
END
  [ -n "$yes" ] && [ -n "$way" ] && [ -f "$way" ] && [ "$rc" = "$1/.envrc" ]
}
git_says() { env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR git -C "$f" rev-parse --path-format=absolute "$1" 2>/dev/null; }

word=@{1-}
case $word in
  edit) refuse '' ;;
  allow|permit|grant)
    [ $# -le 2 ] || refuse ''
    shift
    folder_of "$@" || refuse ''
    own=$(git_says --git-dir) && common=$(git_says --git-common-dir) && top=$(git_says --show-toplevel) || refuse ''
    case $own in "$common"/worktrees/*) ;; *) refuse '' ;; esac
    case $common in /*/.git) main=@{common%/.git} ;; *) refuse '' ;; esac
    case $f in "$top"|"$top"/*) same=$main@{f#"$top"} ;; *) refuse '' ;; esac
    said=' (its .envrc is not the one the person allowed in the main checkout)'
    case $main in *[!A-Za-z0-9._/-]*) ;; *) [ @{#main} -gt 200 ] || said=" (its .envrc is not the one the person allowed in $main)" ;; esac
    cmp -s -- "$f/.envrc" "$same/.envrc" && allowed "$same" || refuse "$said"
    exec "$real" "$word" "$f" ;;
esac
exec "$real" "$@"
`.replaceAll('@{', '${');
}
