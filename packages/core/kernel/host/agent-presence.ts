import { open, readdir, readlink, lstat } from 'node:fs/promises';
import { basename } from 'node:path';

/**
 * "Does an agent of this home still run?" — the second net under a credential's move-aside (`linkCredential`, Antigravity only).
 * The proofs every start makes already stand (the pane is gone, the run file's agent and the child ledger's are gone); this asks
 * the process table once more, only when a regular file stands where our link belongs, and answers yes, no or not proved.
 *
 * WHAT COUNTS (decided by the sign-in page, each point a row of `agent-presence.test.ts`):
 *  - only a process of the daemon's OWN user, and only one that IS the agent: judged by its program (the link `exe`, else `comm`,
 *    else the first word of `cmdline`). Clearly not the agent = never counts, whatever its environment says or hides (the user's
 *    own `systemd` and `(sd-pam)`, whose environment nobody may read, and a dev server an agent left behind with the same HOME);
 *  - the agent, with HOME inside THIS ferret's home, or with an environment that cannot be read = counts; another HOME = no;
 *  - nothing at all can be read of a process that still lives = counts (it could be the agent);
 *  - a process that ends while it is looked at, or a zombie, does not count;
 *  - `/proc` itself unreadable, or more than {@link OWN_PROCESS_CAP} processes of our own user = not proved.
 * No value of an environment leaves the reader: it compares HOME inside and answers a word. The answer names a program and a number.
 */
export const OWN_PROCESS_CAP = 16_384;
/** Entries of `/proc` looked at before the table is called unreadable (the kernel's own pid ceiling is 4,194,304). */
const PROC_ENTRY_CAP = 4_194_304;
/** The head of a `/proc` file read: `comm` is 16 bytes, a first word of `cmdline` and the `HOME` of an environment are short. */
const COMM_BYTES = 64;
const CMDLINE_BYTES = 4_096;
const ENVIRON_BYTES = 262_144;
/** Processes looked at together: each look holds a few descriptors for a moment, and a box with a low descriptor limit must not turn a busy look into "gone". */
const AT_ONCE = 8;

/** What one look at one process gives; `undefined` fields were unreadable, a missing look means the process is gone. */
export interface ProcessLook {
  readonly owner: number;
  /** Program names found (exe, comm, first word of cmdline), base names only; empty when none could be read. */
  readonly programs: readonly string[];
  /** HOME against the asked-for home: `inside` / `elsewhere` / `unreadable` (the environment could not be read or has no HOME in its head). */
  readonly home: 'inside' | 'elsewhere' | 'unreadable';
}
export interface ProcessTable {
  /** Every process number, or a rejection when the table cannot be read. */
  pids(): Promise<readonly number[]>;
  /** One process, or `undefined` once it is gone. `homes` are the spellings of the ferret's home folder (as the kernel names it, and its real path): HOME equal to one or below one is `inside`. */
  look(pid: number, homes: readonly string[]): Promise<ProcessLook | undefined>;
}

export type AgentPresence =
  | { readonly kind: 'clear' }
  | { readonly kind: 'running'; readonly program: string; readonly pid: number }
  | { readonly kind: 'unproved'; readonly why: 'table_unreadable' | 'too_many' };

export interface PresenceQuestion {
  readonly table: ProcessTable;
  readonly uid: number;
  /** This ferret's home folder, spelled as the kernel names it and by its real path (an agent's HOME may be either). */
  readonly homes: readonly string[];
  /** The base names the agent runs under. */
  readonly programs: readonly string[];
}

export async function agentMayRun(question: PresenceQuestion): Promise<AgentPresence> {
  let pids: readonly number[];
  try {
    pids = await question.table.pids();
  } catch {
    return { kind: 'unproved', why: 'table_unreadable' };
  }
  if (pids.length > PROC_ENTRY_CAP) return { kind: 'unproved', why: 'table_unreadable' };
  let own = 0;
  for (let at = 0; at < pids.length; at += AT_ONCE) {
    let looks: { pid: number; look: ProcessLook | undefined }[];
    try {
      looks = await Promise.all(
        pids.slice(at, at + AT_ONCE).map(async pid => ({ pid, look: await question.table.look(pid, question.homes) })),
      );
    } catch {
      // A look that failed for any reason but "the process is gone" is a table that could not be read: not proved.
      return { kind: 'unproved', why: 'table_unreadable' };
    }
    for (const { pid, look } of looks) {
      if (look === undefined || look.owner !== question.uid) continue;
      own += 1;
      if (own > OWN_PROCESS_CAP) return { kind: 'unproved', why: 'too_many' };
      const isAgent = look.programs.some(name => question.programs.includes(name));
      // Nothing at all could be read of it: it could be the agent. A readable program that is not the agent never counts.
      const cannotTell = look.programs.length === 0;
      if (!isAgent && !cannotTell) continue;
      if (look.home === 'elsewhere') continue;
      return { kind: 'running', program: look.programs.find(name => question.programs.includes(name)) ?? '?', pid };
    }
  }
  return { kind: 'clear' };
}

/** A program name that may be said to a person: plain characters only, short. */
export function sayableProgram(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._-]/gu, '');
  return plain === '' ? '?' : plain.slice(0, 32);
}

/** A process that is not there (or ended between two looks): the only failure that means "gone". */
const isGone = (error: unknown): boolean => {
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ESRCH' || code === 'ENOTDIR';
};

/** The head of one `/proc` file: its text, `'denied'` when this user may not read it, `undefined` when the process is gone. */
async function head(path: string, bytes: number): Promise<{ text: string; full: boolean } | 'denied' | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return { text: buffer.subarray(0, bytesRead).toString('latin1'), full: bytesRead === bytes };
  } catch (error) {
    // No permission, too many open files, an I/O error: could not be read, which is never "gone".
    return isGone(error) ? undefined : 'denied';
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The real process table: `/proc`, read asynchronously and never past the heads above. Linux only (elsewhere `pids` rejects). */
export const procTable: ProcessTable = {
  async pids() {
    const names = await readdir('/proc');
    return names.filter(name => /^[0-9]+$/u.test(name)).map(Number);
  },
  async look(pid, homes) {
    const root = `/proc/${pid}`;
    let owner: number;
    try {
      owner = (await lstat(root)).uid;
    } catch (error) {
      if (isGone(error)) return undefined;
      throw error;
    }
    const [comm, cmdline, exe, environ] = await Promise.all([
      head(`${root}/comm`, COMM_BYTES),
      head(`${root}/cmdline`, CMDLINE_BYTES),
      readlink(`${root}/exe`).catch(error => (isGone(error) ? undefined : ('denied' as const))),
      head(`${root}/environ`, ENVIRON_BYTES),
    ]);
    // Gone while it was looked at: everything it had answered "not there".
    if (comm === undefined && cmdline === undefined && environ === undefined && exe === undefined) return undefined;
    const programs: string[] = [];
    if (typeof exe === 'string') programs.push(basename(exe.replace(/ \(deleted\)$/u, '')));
    if (comm !== undefined && comm !== 'denied' && comm.text.trim() !== '') programs.push(comm.text.trim());
    if (cmdline !== undefined && cmdline !== 'denied') {
      const first = cmdline.text.split('\0')[0] ?? '';
      if (first !== '') programs.push(basename(first));
    }
    const homeLook = ((): ProcessLook['home'] => {
      if (environ === undefined || environ === 'denied') return 'unreadable';
      const found = environ.text.split('\0').find(entry => entry.startsWith('HOME='));
      // A zombie's environment is empty and read cleanly: no HOME, so it is no agent's home. A big environment cut at the head with no
      // HOME in it is not proved either way.
      if (found === undefined) return environ.full ? 'unreadable' : 'elsewhere';
      const value = found.slice('HOME='.length);
      return homes.some(home => value === home || value.startsWith(`${home}/`)) ? 'inside' : 'elsewhere';
    })();
    return { owner, programs, home: homeLook };
  },
};
