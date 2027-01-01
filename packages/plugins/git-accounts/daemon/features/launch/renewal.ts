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
  /** One message to a ferret that had Git settings of an account and has none now. Never throws: what it says stands in the file already. */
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

/** How long until the next look while something could not be told (GitHub away when a key is made, a computer too full for Git to answer): later each time, never given up. */
const AGAIN_MINUTES = [1, 2, 5, 15, 60] as const;

/** True for an account taken away and for a folder two projects claim. */
export const NO_ACCOUNT_NOW =
  'Git has no account of Ferretry in this folder any more: `git push` over ssh is refused, and your commits keep the last name and are not signed. If your work needs it, tell the person: once this folder is in one project with a linked account it works again at once, without a restart.';

/** No two looks overlap. None of them throws. */
export function gitSettingsRenewal(deps: RenewalDeps): SettingsRenewal {
  /** Whether the answer is still open (a key that is late, a Git that did not answer): it is asked for again. */
  const one = async (ferret: string, projects: readonly ProjectInfo[]): Promise<boolean> => {
    const folder = await deps.workFolder(ferret);
    if (folder === undefined) return false;
    const { settings, ...rest } = deps;
    const { git, late, unread } = await folderGit({ ...rest, projects: async () => projects }, folder);
    const open = late === true || unread === true;
    // Only when the file really changed, so once: not again at the next look, nor after a restart of the daemon.
    if ((await settings.renew(ferret, open ? { kind: 'unknown' } : git)) === 'account-gone')
      await deps.tell(ferret, NO_ACCOUNT_NOW);
    return open;
  };
  const look = async (only?: string): Promise<boolean> => {
    let late = false;
    try {
      const projects = await deps.projects();
      if (projects === undefined) return false;
      // One ferret that cannot be judged keeps its file and takes nobody else with it.
      for (const ferret of only === undefined ? await deps.ferrets() : [only])
        late =
          (await one(ferret, projects).catch((error: unknown) => {
            deps.log.warn('git-accounts: the Git settings of a running ferret stay as they are', {
              reason: error instanceof Error ? error.name : 'unknown',
            });
            return true;
          })) || late;
    } catch {
      deps.log.warn('git-accounts: the Git settings of the running ferrets stay as they are');
      return true;
    }
    return late;
  };
  let tail: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | undefined;
  let callOff: (() => void) | undefined;
  let times = 0;
  const again = (): void => {
    if (callOff !== undefined) return;
    callOff = deps.after(AGAIN_MINUTES[Math.min(times, AGAIN_MINUTES.length - 1)] ?? 60, () => {
      callOff = undefined;
      times += 1;
      void all();
    });
  };
  const all = (): Promise<void> => {
    if (waiting === undefined) {
      waiting = tail.then(async () => {
        waiting = undefined;
        if (await look()) return again();
        callOff?.();
        callOff = undefined;
        times = 0;
      });
      tail = waiting;
    }
    return waiting;
  };
  return {
    all,
    one: ferret => {
      tail = tail.then(async () => {
        if (await look(ferret)) again();
      });
      return tail;
    },
  };
}
