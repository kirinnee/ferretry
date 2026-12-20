import { dirname, join } from 'node:path';

/** The browser program's name: the same executable the daemon ships as its worker, which also runs as a machine's browser host. */
export const BROWSER_PROGRAM = 'fyd-browser-worker';
/** Said first, so the program runs as the host and not as a worker. */
export const HOST_FLAG = '--host';

export interface ProgramSearch {
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** This worker's own executable, so the program installed beside it is found first. */
  readonly executable: string;
  readonly exists: (path: string) => boolean;
  readonly which: (name: string) => string | undefined;
}

/**
 * Where this machine's browser program is: `FYW_BROWSER_PROGRAM` (named, and never searched past when wrong), the one beside this
 * worker, then the one on the PATH. One sentence when there is none, naming the way to get one.
 */
export function browserCommand(search: ProgramSearch): readonly string[] | string {
  const named = search.environment.FYW_BROWSER_PROGRAM?.trim();
  if (named)
    return search.exists(named) ? [named, HOST_FLAG] : `FYW_BROWSER_PROGRAM names ${named}, which is not there.`;
  const beside = join(dirname(search.executable), BROWSER_PROGRAM);
  if (search.exists(beside)) return [beside, HOST_FLAG];
  const found = search.which(BROWSER_PROGRAM);
  return found === undefined
    ? `${BROWSER_PROGRAM} is not installed beside fyw or on the PATH: install Ferretry's daemon package on this machine, or set FYW_BROWSER_PROGRAM.`
    : [found, HOST_FLAG];
}
