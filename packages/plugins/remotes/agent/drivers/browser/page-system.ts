import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { commandEnvironment } from '../../commands/child.ts';
import { groupReports } from './child.ts';
import type { PageChild } from './pages.ts';

/** The real folders and processes of a page under a yes. */

/**
 * What the browser program gets of this worker's own environment: where programs are, who the user is, the language. No display, no
 * service bus and no HOME of the user's: those three are the folder's or nothing.
 */
const TAKEN = ['PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'FONTCONFIG_FILE', 'FY_CHROME_BIN'] as const;

/** Where this computer keeps what its browsers write: the same place the browser program names for the owner's profiles. */
export const stateHere = (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string =>
  env.FYW_STATE ??
  (platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'fyw')
    : join(env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'fyw'));

/**
 * Chrome puts a socket into its temporary folder and ends at once where that path is longer than about 65 characters, which a folder below the
 * state of a user already is. So the temporary files have a short place of their own, with the same name at the end, and go with the folder.
 */
const SHORT = '/tmp';
const shortFor = (own: string): string => join(SHORT, `fyw-${own}-`);
export const temporaryOf = (folder: string): string => `${shortFor(basename(dirname(folder)))}${basename(folder)}`;

/** Every folder of this worker's pages. Another worker on this computer has its own beside it. */
export const pageFolders = (state: string, own: string) => {
  const all = join(state, 'pages', own);
  return {
    make: async (): Promise<string> => {
      await mkdir(all, { recursive: true, mode: 0o700 });
      // Everybody can write there, so the name is a new one that nobody could have known.
      const temporary = await mkdtemp(shortFor(own));
      const folder = join(all, temporary.slice(shortFor(own).length));
      await mkdir(folder, { mode: 0o700 });
      await mkdir(join(folder, 'home'), { mode: 0o700 });
      return folder;
    },
    remove,
    /** What stands now, and the way to take exactly that away: only once the processes of whoever left it are ended. */
    standing: (): (() => Promise<void>) => {
      let left: string[] = [];
      try {
        left = readdirSync(all);
      } catch {
        // Nothing was ever opened here.
      }
      return async () => void (await Promise.all(left.map(async name => await remove(join(all, name)))));
    },
  };
};

async function remove(folder: string): Promise<boolean> {
  const temporary = temporaryOf(folder);
  // Both go down by what stands there and never through a link; in a place everybody can write to, only a folder of this user's.
  for (const one of [folder, ...(isOwnFolder(temporary) ? [temporary] : [])])
    await rm(one, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  return !existsSync(folder) && !isOwnFolder(temporary);
}

function isOwnFolder(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && stat.uid === process.getuid?.();
  } catch {
    return false;
  }
}

/** Whether the command line of any process here names the folder. Without `/proc` nobody can tell, and nothing is said. */
export function namedInProcesses(folder: string, proc = '/proc'): boolean {
  let names: string[];
  try {
    names = readdirSync(proc);
  } catch {
    return false;
  }
  return names.some(name => {
    if (!/^\d+$/u.test(name) || Number(name) === process.pid) return false;
    try {
      return readFileSync(join(proc, name, 'cmdline'), 'latin1').includes(folder);
    } catch {
      return false;
    }
  });
}

/** Starts the browser program in a session of its own, with the folder as its HOME and its whole state, and temporary files that go with it. */
export async function startPageProgram(
  command: readonly string[],
  place: { readonly folder: string; readonly mark: string },
  env: Readonly<Record<string, string | undefined>>,
  onGroup: (group: number) => void,
): Promise<PageChild | undefined> {
  const [program = '', ...args] = command;
  const { folder, mark } = place;
  const child: ChildProcess = spawn(program, args, {
    cwd: folder,
    env: {
      ...commandEnvironment(Object.fromEntries(TAKEN.map(name => [name, env[name]])), mark),
      HOME: join(folder, 'home'),
      TMPDIR: temporaryOf(folder),
      FYW_STATE: folder,
      FYW_GROUPS_FD: '3',
      // Chrome's own, so a user's FY_ setting above is the one word of ours it keeps.
      ...(env.FY_CHROME_BIN === undefined ? {} : { FY_CHROME_BIN: env.FY_CHROME_BIN }),
    },
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    detached: true,
  });
  groupReports(child.stdio[3] as Readable | null | undefined, (group, began) => {
    if (began) onGroup(group);
  });
  const exited = new Promise<number | null>(done => child.once('close', code => done(code)));
  const started = await new Promise<boolean>(done => {
    child.once('spawn', () => done(true));
    child.once('error', () => done(false));
  });
  child.on('error', () => undefined);
  const out = child.stdout as Readable;
  out.setEncoding('utf8');
  child.stdin?.on('error', () => undefined);
  return !started || child.pid === undefined
    ? undefined
    : { output: out as AsyncIterable<string>, write: text => void child.stdin?.write(text), exited, group: child.pid };
}
