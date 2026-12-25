import { dirname, isAbsolute } from 'node:path';

/**
 * The folder the running daemon was launched from: the install's link, not the store path behind it (THE LAUNCHED PATH IS
 * `argv0` when absolute, else `execPath`). The client program sits beside it. One rule, read by the update launch and by
 * {@link launchGuardFor}, so the two never disagree about where `fy` is.
 */
export function launchedFolder(facts: { readonly argv0: string; readonly execPath: string }): string {
  return dirname(isAbsolute(facts.argv0) ? facts.argv0 : facts.execPath);
}
