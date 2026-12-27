import type { FileIdentity, HostFs } from './adapters/node-fs.ts';
import { agentMayRun, sayableProgram, type ProcessTable } from './agent-presence.ts';
import { RootError } from './root-reads.ts';

/**
 * Antigravity renews its sign-in at its own start and may leave a REGULAR FILE of its own where Ferretry's link to the person's
 * sign-in belongs (`linkCredential`). Ferretry never writes, replaces or deletes the person's own file; it moves THIS ferret's file
 * aside, inside this ferret's home, and makes its link again. This file holds the small rules of that one move; the move itself and
 * the order of its steps are in `roots.ts` `linkCredential`.
 */

/** What may stand at the name and be moved: the sign-in is a small private file, onboarding.json (the consent record) may be 0644. */
export type SetAsideKind = 'sign-in' | 'consent';
/** A real sign-in file is about 600 bytes; nothing past this is a sign-in. */
export const SET_ASIDE_MAX_BYTES = 16_384;

/** Whether what stands at the name is plain enough to be moved aside: a regular file, one name, the daemon's own user, small, and a mode nobody else may write. */
export function plainEnough(found: FileIdentity, uid: number | undefined, kind: SetAsideKind): boolean {
  if (uid === undefined || found.kind !== 'file' || found.links !== 1 || found.owner !== uid) return false;
  if (found.size > SET_ASIDE_MAX_BYTES) return false;
  const mode = found.mode & 0o777;
  // The sign-in: exactly 0600. The consent record: its own user writes it, nobody else may (agy writes it 0644).
  return kind === 'sign-in' ? mode === 0o600 : (mode & 0o022) === 0 && (mode & 0o200) !== 0;
}

/** The one fixed name beside the link's place; a newer file takes the older one's place in the same rename. */
export const setAsideName = (leaf: string): string => `.${leaf}.set-aside`;

/**
 * Keep the sign-in's set-aside until Sunday's try has shown that the person's own file still signs in after a renewal; then ONE line
 * (this constant) deletes it right after the link stands. The consent record holds no sign-in and is never kept.
 */
const KEEP_SIGN_IN_SET_ASIDE = true;

/** Refusal words carried in `RootError.detail`: what a person is told is the plugin's, these only say which case it was. */
const SET_ASIDE_DETAIL = {
  notPlain: 'not_plain',
  /** `agent_running:<program>:<number>`; the program is plain characters, the number a process number. */
  agentRunning: 'agent_running',
  notProved: 'not_proved',
} as const;

/** Things that go one after another per key (a ferret's home): the lock around "proof, move, link". */
export class OneAtATime {
  readonly #tails = new Map<string, Promise<unknown>>();
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#tails.get(key) ?? Promise.resolve();
    const mine = before.then(work, work);
    const tail = mine.catch(() => undefined);
    this.#tails.set(key, tail);
    try {
      return await mine;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

/** The spellings an agent's HOME may have: the folder as the kernel names it, and its real path when that differs (a home reached over a link). */
export async function homeSpellings(fs: Pick<HostFs, 'realpath'>, named: string): Promise<readonly string[]> {
  const real = await fs.realpath(named).catch(() => named);
  return real === named ? [named] : [named, real];
}

/** The folders the agent is installed into (any version below), for each spelling of the daemon's home: `<home>/<plugin downloads folder>/<program>`. */
export function agentFolders(daemonHomes: readonly string[], downloads: string): readonly string[] {
  return daemonHomes.flatMap(home =>
    AGENT_PROGRAMS.map(program => `${home.replace(/\/+$/u, '')}/${downloads}/${program}`),
  );
}

/**
 * What the agent is called, and where it is installed: `agy` is the NAME of the program a person starts from their PATH AND the name of the folder
 * Ferretry unpacks it into (`<plugin downloads>/agy/<version>/`); the installed FILE itself is called `antigravity`, so the name alone would never
 * see it (and Google's own editor has that file name too). Both facts come from this one constant.
 */
const AGENT_PROGRAMS: readonly string[] = ['agy'];

export interface RenewedFile {
  readonly fs: Pick<HostFs, 'identity' | 'rename' | 'unlink'>;
  /** What stands at the link's name now (judged by `lstat`, never followed). */
  readonly found: FileIdentity;
  /** The link's name and the fixed name beside it, both reached through the checked folder's descriptor. */
  readonly leafAt: string;
  readonly asideAt: string;
  readonly uid: number | undefined;
  readonly kind: SetAsideKind;
  /** This ferret's home folder as the kernel names it and by its real path: the HOME the agent runs with is one of them or below it. */
  readonly ferretHomes: readonly string[];
  /** The folders the agent is installed into (`agentFolders`). */
  readonly agentFolders: readonly string[];
  readonly table: ProcessTable;
}

/**
 * The move: judged plain, nothing of this home running (proved), looked at again, then ONE rename to the fixed name (replacing the
 * older set-aside in the same move). The file is never opened, read or logged. Returns what to do once the link stands. Every
 * refusal changes nothing.
 */
export async function moveAsideRenewed(input: RenewedFile): Promise<{ readonly finish: () => Promise<void> }> {
  const { fs, found, leafAt, asideAt, uid, kind } = input;
  if (!plainEnough(found, uid, kind)) throw new RootError('sign_in_not_plain', SET_ASIDE_DETAIL.notPlain);
  // An older set-aside is replaced by this one, but only when it is a plain file of ours too: never a blind overwrite of anything else.
  const standing = await fs.identity(asideAt);
  if (standing !== undefined && !plainEnough(standing, uid, kind))
    throw new RootError('sign_in_not_plain', SET_ASIDE_DETAIL.notPlain);
  const presence = await agentMayRun({
    table: input.table,
    uid: uid as number,
    homes: input.ferretHomes,
    programs: AGENT_PROGRAMS,
    folders: input.agentFolders,
  });
  if (presence.kind === 'running')
    throw new RootError(
      'agent_may_run',
      `${SET_ASIDE_DETAIL.agentRunning}:${sayableProgram(presence.program)}:${presence.pid}`,
    );
  if (presence.kind === 'unproved') throw new RootError('agent_may_run', SET_ASIDE_DETAIL.notProved);
  // Looked at again right before the move: it must be the very file that was judged.
  const again = await fs.identity(leafAt);
  if (again === undefined || again.kind !== 'file' || again.device !== found.device || again.inode !== found.inode)
    throw new RootError('changed');
  await fs.rename(leafAt, asideAt);
  const moved = await fs.identity(asideAt);
  if (moved === undefined || moved.device !== found.device || moved.inode !== found.inode)
    throw new RootError('changed');
  const dropIt = kind === 'consent' || !KEEP_SIGN_IN_SET_ASIDE;
  return {
    finish: async () => {
      if (dropIt) await fs.unlink(asideAt).catch(() => undefined);
    },
  };
}
