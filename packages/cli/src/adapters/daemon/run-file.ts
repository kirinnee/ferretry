import { HOME_PORT_FILE, homePortAccepted, homePortAcceptedPath } from '@ferretry/kernel/contract/home-port';
import { readFile } from 'node:fs/promises';
import { parseDaemonRun } from '../../lib/address.ts';
import type { RestartFacts } from '../../lib/daemon/restart-bind.ts';
import { daemonRunPath } from '../../lib/home.ts';

/**
 * Reads the daemon's run record (`<home>/run/daemon.json`), or `undefined` when it is absent or unreadable.
 * Swallowing the error is right here: the caller then has no recorded address, which is an answer it handles (a default
 * home dials the well-known address, a named home is told it has none), and which fails visibly as "the daemon is not
 * answering" instead of refusing to run a command over a file this client does not own.
 */
export async function readDaemonRunDocument(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The port this home's configuration has IN EFFECT, from the record the daemon keeps of what it put into effect: never
 * the text on disk, which may be an edit still held for the owner. `undefined` when it names none (or nothing is
 * accepted yet): a client of the default home then dials the well-known address, and a client of a named home
 * (`FY_HOME`) is told it has none.
 */
export async function readHomePort(home: string): Promise<number | undefined> {
  const outcome = homePortAccepted(await readDaemonRunDocument(homePortAcceptedPath(home)));
  return outcome.kind === 'port' ? outcome.port : undefined;
}

/**
 * What a restart of a direct daemon knows about where it binds, read BEFORE the old daemon is stopped: `FY_PORT` as the
 * restarting shell has it, the port the home's configuration has in effect, and the run record of the daemon that answers.
 */
export async function readRestartFacts(
  environment: { readonly FY_PORT?: string | undefined },
  home: string,
): Promise<RestartFacts> {
  const run = parseDaemonRun(await readDaemonRunDocument(daemonRunPath(home)));
  // The daemon reads the file on disk FIRST. With no file there is nothing in effect to name, whatever an old accepted
  // record still says, so such a home has no configured port here.
  const configured = (await readDaemonRunDocument(`${home}/${HOME_PORT_FILE}`)) !== undefined;
  return {
    shellPort: environment.FY_PORT,
    homePort: configured ? await readHomePort(home) : undefined,
    recorded: run === undefined ? undefined : { host: run.host, port: run.port, pid: run.pid },
  };
}
