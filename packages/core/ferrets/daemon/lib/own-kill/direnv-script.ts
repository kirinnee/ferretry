/**
 * Ferretry's own `direnv` for a ferret (docs/project-tools.md): the yes to a folder's `.envrc` is the PERSON'S, because every ferret's
 * commands, and the person's own terminal, then run that file by themselves. The four words that give such a yes (`edit` gives one when
 * the file is saved) are refused with one sentence; everything else goes to the real direnv unchanged.
 *
 * It stops accidents, not intent, like the `pkill` beside it: the real program by its path still works. It stands in the folder only
 * where the daemon found a real direnv, so a computer without one never seems to have it.
 */
export const OWN_DIRENV_NAME = 'direnv';

/** The text of the file. It looks for the real program on `PATH`, past its own folder, each time (one installed or moved later is found). */
export function ownDirenvScript(): string {
  return String.raw`#!/bin/sh
# Written by Ferretry for this ferret: direnv, but only the person says yes to a folder.
case "@{1-}" in
  allow|permit|grant|edit)
    echo "ferretry: direnv $1 is the person's to run: it lets this folder's .envrc run by itself for every ferret and in their own terminal. Ask them to run it in a terminal of their own." >&2
    exit 1 ;;
esac
here=@{0%/*}
IFS=:
set -f
for d in $PATH; do
  [ -n "$d" ] && [ "$d" != "$here" ] || continue
  if [ -f "$d/direnv" ] && [ -x "$d/direnv" ]; then unset IFS; exec "$d/direnv" "$@"; fi
done
echo "direnv: command not found" >&2
exit 127
`.replaceAll('@{', '${');
}
