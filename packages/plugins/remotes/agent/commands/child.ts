import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Readable } from 'node:stream';

/**
 * ONE COMMAND AS A PROCESS, and the end of everything it started.
 *
 * It is started from its words, never through a shell, with no input, in a session and process group of its own, as the user this
 * worker runs as. Everything it starts inherits one MARK in its environment: this worker's, the grant's and the command's own name. So
 * an end finds two kinds of process: what is still in the group, and what left it (`setsid`, a daemon) but still carries the mark. Where
 * the system says who started whom (`/proc`), a third: every process of its session and below it. A shell with a person at it gives each job
 * a group of its own, and `sudo` opens a further session whose environment nobody may read, so only this look finds those.
 *
 * NOT FOUND, and said so in docs/remotes.md: a program that empties its environment after it left the group, and work handed to a
 * service that was already running (a service manager, a container engine, a scheduler). FOUND AND NOT OURS TO END: what became
 * another user (`sudo`); an end says so instead of claiming it.
 */

/** The variable that carries the mark. Every other variable of Ferretry's own is taken out of what a command gets. */
const MARK_VARIABLE = 'FYW_COMMAND';
const OWN_VARIABLE = /^FYW?_/u;

/** How long after the soft signal the hard one comes. */
const HARD_AFTER_MS = 5_000;
const LOOK_EVERY_MS = 100;

export interface CommandSpec {
  readonly argv: readonly string[];
  readonly dir?: string;
  readonly mark: string;
}

export interface CommandExit {
  readonly code: number | null;
  readonly signal?: string;
}

export interface CommandChild {
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly stderr: AsyncIterable<Uint8Array>;
  /** The command itself ended. What it started may still run. */
  readonly exited: Promise<CommandExit>;
  /** Its process group, which is its own. */
  readonly group: number;
}

export type CommandStart =
  | { readonly ok: true; readonly child: CommandChild }
  | { readonly ok: false; readonly sentence: string };

/** What a command gets of this worker's environment: all of it but Ferretry's own variables, and its mark. */
export function commandEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  mark: string,
): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && !OWN_VARIABLE.test(entry[0]),
      ),
    ),
    [MARK_VARIABLE]: mark,
  };
}

interface Standing {
  readonly pid: number;
  readonly parent: number;
  readonly session: number;
  /** When it started, in the system's ticks: with the number it names one process for ever. */
  readonly start: string;
}

/** Every process of this computer as `/proc` tells it to everybody. Empty where there is none (macOS). */
function standing(): readonly Standing[] {
  let names: string[];
  try {
    names = readdirSync('/proc');
  } catch {
    return [];
  }
  return names.flatMap(name => {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return [];
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'latin1');
      // The name of the program stands in brackets and may hold anything; the fields after it are numbers.
      const [state, parent, , session, ...more] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (state === 'Z') return [];
      return [{ pid, parent: Number(parent), session: Number(session), start: more[15] ?? '' }];
    } catch {
      return [];
    }
  });
}

/** By the number of a group: every process once seen in its session or below it that still stands, by its number and its start. */
const followed = new Map<number, ReadonlyMap<number, string>>();

/**
 * Looks at what was started in these groups: each one began a session of its own, and what is below one of it counts too, in whatever session.
 * What was seen once stays on the list when its parent is gone. NOT FOUND: what left the session and lost its parent before the first look.
 */
function follow(groups: Iterable<number>): readonly number[] {
  const wanted = [...groups];
  if (wanted.length === 0) return [];
  const all = standing();
  const below = new Map<number, Standing[]>();
  for (const one of all) below.set(one.parent, [...(below.get(one.parent) ?? []), one]);
  const every = new Set<number>();
  for (const group of wanted) {
    const before = followed.get(group);
    const next = all.filter(
      one => one.session === group || one.pid === group || (before?.has(one.pid) && before.get(one.pid) === one.start),
    );
    const found = new Map<number, string>();
    for (let one = next.pop(); one !== undefined; one = next.pop()) {
      if (found.has(one.pid)) continue;
      found.set(one.pid, one.start);
      next.push(...(below.get(one.pid) ?? []));
    }
    if (found.size === 0) followed.delete(group);
    else followed.set(group, found);
    for (const pid of found.keys()) every.add(pid);
  }
  return [...every];
}

const lookAtProcess = (pid: number): 'gone' | 'ours' | 'theirs' => {
  try {
    process.kill(pid, 0);
    return 'ours';
  } catch (reason) {
    return (reason as NodeJS.ErrnoException).code === 'EPERM' ? 'theirs' : 'gone';
  }
};

/** The processes of this user that carry a mark beginning with `prefix`, read from `/proc`. One that cannot be read is not ours to end. */
function markedProcesses(prefix: string, proc = '/proc'): readonly number[] {
  const wanted = `\0${MARK_VARIABLE}=${prefix}`;
  let names: string[];
  try {
    names = readdirSync(proc);
  } catch {
    return []; // No /proc (macOS): the process group is all there is to go by.
  }
  return names.flatMap(name => {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return [];
    try {
      return `\0${readFileSync(`${proc}/${name}/environ`, 'latin1')}`.includes(wanted) ? [pid] : [];
    } catch {
      return [];
    }
  });
}

const signalTo = (target: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(target, signal);
  } catch {
    // Gone between the look and the signal.
  }
};
/** `theirs`: it has members, and none of them is this user's to signal. */
const lookAtGroup = (group: number): 'gone' | 'ours' | 'theirs' => lookAtProcess(-group);
const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

/**
 * Looks anew at every group, and forgets one of which nothing stands: the number may belong to a stranger from then on, so it is never
 * signalled again. While one process of its session stands the system gives its number to nobody.
 */
export function forgetEmpty(groups: Set<number>): void {
  follow(groups);
  for (const group of groups)
    if (lookAtGroup(group) === 'gone' && (followed.get(group)?.size ?? 0) === 0) {
      groups.delete(group);
      followed.delete(group);
    }
}

/** Something of a group stands, and none of it is this user's to signal. */
function theirsAlone(group: number): boolean {
  const seen = new Set([lookAtGroup(group), ...[...(followed.get(group)?.keys() ?? [])].map(lookAtProcess)]);
  return seen.has('theirs') && !seen.has('ours');
}

/** What still runs of a command that has ended. */
export function whatIsLeft(mark: string, group: number): 'ours' | 'theirs' | undefined {
  const seen = new Set([lookAtGroup(group), ...follow([group]).map(lookAtProcess)]);
  if (seen.has('ours') || markedProcesses(mark).length > 0) return 'ours';
  return seen.has('theirs') ? 'theirs' : undefined;
}

/**
 * Ends the groups and everything that carries a mark beginning with `prefix`: the soft signal, then the hard one, looking again until
 * nothing is left. `true` when none is, `false` when what still runs is another user's. With no group it ends what an earlier run of
 * this worker left behind (one that was killed hard could not do it itself).
 */
export async function endMarked(prefix: string, known: Iterable<number> = []): Promise<boolean> {
  const from = performance.now();
  const told = new Set<number>();
  const groups = new Set(known);
  for (;;) {
    // The list and the signals are of one moment: a number that went to somebody else is on it no more.
    forgetEmpty(groups);
    const listed = [...groups].flatMap(group => [...(followed.get(group)?.keys() ?? [])]);
    const marked = markedProcesses(prefix);
    const hard = performance.now() - from >= HARD_AFTER_MS;
    const ours = [...groups].filter(group => lookAtGroup(group) === 'ours').map(group => -group);
    const below = listed.filter(pid => lookAtProcess(pid) === 'ours');
    if (marked.length + ours.length + below.length === 0) {
      // What ended between the two looks above is gone, and nobody else's.
      forgetEmpty(groups);
      if (groups.size === 0) return true;
      if (hard && [...groups].every(theirsAlone)) return false;
    }
    // The soft signal goes to each once; one found later (started meanwhile) gets it then. The hard one goes every time.
    for (const target of new Set([...ours, ...marked, ...below]))
      if (hard || !told.has(target)) {
        told.add(target);
        signalTo(target, hard ? 'SIGKILL' : 'SIGTERM');
      }
    await pause(LOOK_EVERY_MS);
  }
}

export async function startCommand(
  spec: CommandSpec,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): Promise<CommandStart> {
  const dir = resolve(home, spec.dir ?? '.');
  try {
    if (!statSync(dir).isDirectory()) return { ok: false, sentence: `${dir} is not a folder there.` };
  } catch {
    return { ok: false, sentence: `There is no folder ${dir} there, or this worker may not open it.` };
  }
  const [program = '', ...args] = spec.argv;
  const child = spawn(program, args, {
    cwd: dir,
    env: commandEnvironment(env, spec.mark),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    shell: false,
  });
  const exited = new Promise<CommandExit>(done =>
    child.once('exit', (code, signal) => done({ code, ...(signal === null ? {} : { signal }) })),
  );
  const trouble = await new Promise<NodeJS.ErrnoException | undefined>(done => {
    child.once('spawn', () => done(undefined));
    child.once('error', done);
  });
  child.on('error', () => undefined);
  const group = child.pid;
  if (trouble !== undefined || group === undefined)
    return {
      ok: false,
      sentence:
        trouble?.code === 'ENOENT'
          ? `There is no program ${JSON.stringify(program)} there.`
          : trouble?.code === 'EACCES'
            ? `${JSON.stringify(program)} may not be run there.`
            : `${JSON.stringify(program)} could not be started there.`,
    };
  return {
    ok: true,
    child: {
      stdout: child.stdout as Readable,
      stderr: child.stderr as Readable,
      exited,
      group,
    },
  };
}
