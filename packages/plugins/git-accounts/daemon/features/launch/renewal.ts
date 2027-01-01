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
  readonly log: Pick<Log, 'warn'>;
}

/** Answers the function to call after any change. Two calls never overlap, and any number of calls during a run make ONE more. */
export function gitSettingsRenewal(deps: RenewalDeps): () => Promise<void> {
  const one = async (ferret: string, projects: readonly ProjectInfo[]): Promise<void> => {
    const folder = await deps.workFolder(ferret);
    if (folder === undefined) return;
    const { settings, ...rest } = deps;
    const { git, late } = await folderGit({ ...rest, projects: async () => projects }, folder);
    await settings.renew(ferret, late === true ? { kind: 'unknown' } : git);
  };
  const run = async (): Promise<void> => {
    try {
      const projects = await deps.projects();
      if (projects === undefined) return;
      // One ferret that cannot be judged keeps its file and takes nobody else with it.
      for (const ferret of await deps.ferrets())
        await one(ferret, projects).catch((error: unknown) => {
          deps.log.warn('git-accounts: the Git settings of a running ferret stay as they are', {
            reason: error instanceof Error ? error.name : 'unknown',
          });
        });
    } catch {
      deps.log.warn('git-accounts: the Git settings of the running ferrets stay as they are');
    }
  };
  let tail: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | undefined;
  return () => {
    if (waiting === undefined) {
      waiting = tail.then(async () => {
        waiting = undefined;
        await run();
      });
      tail = waiting;
    }
    return waiting;
  };
}
