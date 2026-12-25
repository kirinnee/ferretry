import { basename, dirname } from 'node:path';

/** Ferretry's own client program for a ferret: a two-line `sh` file that starts the client this daemon belongs to. */

/** Whether `path` is a plain absolute path a quoted `sh` word can carry: no control character, not relative. */
function plain(path: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a control character in a path is the very thing refused
  return path.startsWith('/') && !/[\u0000-\u001f\u007f]/u.test(path);
}

/**
 * The text of the `fy` file, or `undefined` when `target` is not a path that can be written into it safely. It runs the
 * program by its absolute path, so no other `fy` earlier on the `PATH` (a project's, a stale install's) is ever the one a
 * ferret gets; `exec` keeps the exit code and the signals as they are.
 */
export function ownFyScript(target: string | undefined): string | undefined {
  if (target === undefined || !plain(target)) return undefined;
  return `#!/bin/sh\n# Ferretry's own client: the one this daemon belongs to, first on a ferret's PATH.\nexec '${target.replace(/'/gu, `'\\''`)}' "$@"\n`;
}

/**
 * What the client's file says when the client is not beside the daemon any more (an update moved or removed it): one sentence on
 * standard error and exit 127, as a missing program ends. Never a dead path, never a silent fall through to another client.
 */
export function ownFyGoneScript(): string {
  return '#!/bin/sh\n# Ferretry\'s own client: none lies beside the daemon any more.\necho "Ferretry\'s own client is not installed beside the daemon any more: reinstall it or restart the daemon" >&2\nexit 127\n';
}

/** The kernel's lookup of a plain command name: the folders asked for first, then the daemon's own `PATH`. */
export type WhichProgram = (
  name: string,
  options: { readonly directories: readonly string[] },
) => Promise<string | undefined>;

/**
 * Whether a runnable file stands at `path` ITSELF. The lookup is asked for the file's name in the one folder it should lie in; it also
 * searches the daemon's `PATH` behind that folder, so an answer counts only when it is exactly `path`: a client found on a `PATH`
 * is never the one beside the daemon. A lookup that fails is "no".
 */
export async function runnableAt(path: string, which: WhichProgram): Promise<boolean> {
  try {
    return (await which(basename(path), { directories: [dirname(path)] })) === path;
  } catch {
    return false;
  }
}
