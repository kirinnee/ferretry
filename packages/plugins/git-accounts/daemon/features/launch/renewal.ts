/** Brings the settings file of every ferret that runs in line with what the ownership rule says NOW: an account connected, changed or taken away. */
import type { Log } from '@ferretry/kernel/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import type { GitAccount } from '../../../contract/index.ts';
import type { FerretSettings } from './ferret-settings.ts';
import { type AccountLaunchDeps, folderGit } from './parts.ts';

export interface RenewalDeps extends Omit<AccountLaunchDeps, 'projects' | 'settings'> {
  /** `undefined`: Projects cannot be asked, which is not "there are none": every file then stays as it is. */
  readonly projects: () => Promise<readonly ProjectInfo[] | undefined>;
  readonly accounts: () => Promise<readonly GitAccount[]>;
  readonly settings: Pick<FerretSettings, 'renew'>;
  /** The ferrets that are not stopped, and the folder each works in (`undefined`: it cannot be told now). */
  readonly ferrets: () => Promise<readonly string[]>;
  readonly workFolder: (ferret: string) => Promise<string | undefined>;
  /** One of the two sentences below to a ferret. Never throws: what it says stands in the file already. */
  readonly tell: (ferret: string, message: string) => Promise<void>;
  /** Calls `look` once, so many minutes from now. Answers how to call it off. */
  readonly after: (minutes: number, look: () => void) => () => void;
  readonly log: Pick<Log, 'warn'>;
}

export interface SettingsRenewal {
  /** After any change: every ferret that runs. Any number of calls during a run make ONE more. */
  readonly all: () => Promise<void>;
  readonly one: (ferret: string) => Promise<void>;
}

/**
 * How long until the next look at a ferret while something could not be told (GitHub away when a key is made, a computer too full for Git to
 * answer): later each time, never given up. Each ferret counts for itself: one that stays open for hours holds no new one back.
 */
const AGAIN_MINUTES = [1, 2, 5, 15, 60] as const;

/** True for an account taken away and for a folder two projects claim. The Mailbox knows both sentences word for word (`GIT_ACCOUNT_NOTES`). */
export const NO_ACCOUNT_NOW =
  'Git has no account of Ferretry in this folder any more: `git push` over ssh is refused, and your commits keep the last name and are not signed. If your work needs it, tell the person: once this folder is in one project with a linked account it works again at once, without a restart.';
/** True for an account that is there again and for a folder above linked repositories. It takes the place of the first one where that still waits. */
export const GIT_IS_BACK =
  'Git works in this folder now, whatever you were told before about a missing account: commit and push as usual. A push that is closed here says so itself.';

/** The key of a look at everybody that did not go through; no ferret is called so. */
const EVERYBODY = '';

/** No two looks overlap. None of them throws. */
export function gitSettingsRenewal(deps: RenewalDeps): SettingsRenewal {
  /** Whether the answer is still open (a key that is late, a Git that did not answer): it is asked for again. */
  const one = async (ferret: string, projects: readonly ProjectInfo[]): Promise<boolean> => {
    const folder = await deps.workFolder(ferret);
    if (folder === undefined) return false;
    const { settings, ...rest } = deps;
    const { git, late, unread } = await folderGit({ ...rest, projects: async () => projects }, folder);
    const open = late === true || unread === true;
    // What the file says decides, so once: not again at the next look, nor after a restart of the daemon.
    const change = await settings.renew(ferret, open ? { kind: 'unknown' } : git);
    if (change === 'account-gone') await deps.tell(ferret, NO_ACCOUNT_NOW);
    if (change === 'back') await deps.tell(ferret, GIT_IS_BACK);
    return open;
  };
  /** The ferrets whose answer is still open, each with its own count and its own next look. `EVERYBODY`: the last look at all of them failed. */
  const open = new Map<string, { times: number; callOff?: (() => void) | undefined }>();
  const settled = (key: string): void => {
    open.get(key)?.callOff?.();
    open.delete(key);
  };
  const later = (key: string): void => {
    const its = open.get(key) ?? { times: 0 };
    open.set(key, its);
    its.callOff ??= deps.after(AGAIN_MINUTES[Math.min(its.times, AGAIN_MINUTES.length - 1)] ?? 60, () => {
      its.callOff = undefined;
      its.times += 1;
      void inTurn(async () => await (key === EVERYBODY ? everybody() : single(key, true)));
    });
  };
  const failed = (key: string): void => {
    deps.log.warn('git-accounts: the Git settings of the running ferrets stay as they are');
    later(key);
  };
  const lookAt = async (ferret: string, projects: readonly ProjectInfo[]): Promise<void> => {
    const asksAgain = await one(ferret, projects).catch((error: unknown) => {
      deps.log.warn('git-accounts: the Git settings of a running ferret stay as they are', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return true;
    });
    (asksAgain ? later : settled)(ferret);
  };
  const everybody = async (): Promise<void> => {
    try {
      const projects = await deps.projects();
      const live = projects === undefined ? [] : await deps.ferrets();
      for (const key of [...open.keys()]) if (!live.includes(key)) settled(key);
      // One ferret that cannot be judged keeps its file and takes nobody else with it.
      for (const ferret of live) await lookAt(ferret, projects ?? []);
    } catch {
      failed(EVERYBODY);
    }
  };
  const single = async (ferret: string, again = false): Promise<void> => {
    try {
      const projects = await deps.projects();
      if (projects === undefined || (again && !(await deps.ferrets()).includes(ferret))) return settled(ferret);
      await lookAt(ferret, projects);
    } catch {
      failed(ferret);
    }
  };
  let tail: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | undefined;
  const inTurn = (look: () => Promise<void>): Promise<void> => {
    tail = tail.then(look);
    return tail;
  };
  return {
    all: () => {
      waiting ??= inTurn(async () => {
        waiting = undefined;
        await everybody();
      });
      return waiting;
    },
    one: ferret => inTurn(async () => await single(ferret)),
  };
}
