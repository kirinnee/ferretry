import type { FencedPath, RootsPort } from '@ferretry/kernel/contract';
import { OwnFolder } from './sessions-root.ts';

/** `'` in a single-quoted shell word. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'"'"'`)}'`;

/**
 * The launcher's text: it finds the client on the DAEMON's own PATH (the one this launch saw), at every call, and runs it.
 * It never names the real file the client was at when the launch was made: a machine update that moves it (`…/current/fy` is a
 * link) is followed by the next call, so a tool that asks its pane's PATH for the client again after an update gets the new
 * build. The pane's own PATH is put back before the client runs, so everything the client starts sees the shell as before.
 */
function launcherText(client: string, daemonPath: string): string {
  return [
    '#!/bin/sh',
    "# The ferret's own client, found where the daemon finds it. Made anew at every launch.",
    'pane=$PATH',
    `PATH=${quoted(daemonPath)}`,
    `found=$(command -v ${quoted(client)}) || { PATH=$pane; echo ${quoted(`${client}: not found on the daemon's PATH`)} >&2; exit 127; }`,
    'PATH=$pane',
    'exec "$found" "$@"',
    '',
  ].join('\n');
}

/**
 * Makes `<this ferret's session folder>/bin/<client>` (`0700` folder, `0755` file) and answers the folder, which a launch that
 * enters a project shell puts in FRONT of the pane's PATH: the shell's tools win, except the client the ferret speaks to its
 * daemon with (a shell's `fy` of another build cannot say the ferret is done). It is written only for a launch with a shell. A
 * failure is said once (the class of the error, never its text) and answers `undefined`: the launch goes on without it.
 */
export function ownClientFolder(
  roots: Pick<RootsPort, 'root'>,
  client: string,
  daemonPath: () => string | undefined,
  said: (errorClass: string) => void,
): (ferret: string) => Promise<string | undefined> {
  return async ferret => {
    const path = daemonPath();
    if (path === undefined || path === '') return undefined;
    try {
      const root = roots.root('sessions', { subfolder: ferret });
      await new OwnFolder(root).ensure();
      const at = (entry: string): FencedPath => {
        const resolved = root.resolve(entry);
        if (!resolved.ok) throw new Error(`the client folder is outside its root (${resolved.error})`);
        return resolved.value;
      };
      const folder = at('bin');
      await root.makeDirectory(folder, { mode: 0o700 });
      for (const entry of await root.list(folder)) if (entry !== client) await root.remove(at(`bin/${entry}`));
      await root.publish(at(`bin/${client}`), new TextEncoder().encode(launcherText(client, path)), { mode: 0o755 });
      return folder.replace(/\/\.?$/u, '');
    } catch (error) {
      said(error instanceof Error ? error.constructor.name : typeof error);
      return undefined;
    }
  };
}
