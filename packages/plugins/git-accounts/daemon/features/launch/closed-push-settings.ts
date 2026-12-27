/** The Git settings file that closes a push to every linked repository of this computer (`lib/closed-pushes.ts`): one file for all ferrets. */
import type { KernelPorts, Log } from '@ferretry/kernel/contract';
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { personPushRules } from '../../adapters/push-rules.ts';
import { forgeFor } from '../../forges/index.ts';
import { closedPushes, linkedRepositories } from '../../lib/closed-pushes.ts';
import type { TrustedLaunch } from '../../lib/program-locator.ts';

const FILE = 'closed-pushes.gitconfig';

export interface ClosedPushHost {
  readonly spawn: Pick<KernelPorts['spawn'], 'run'>;
  readonly paths: Pick<KernelPorts['paths'], 'home'>;
  readonly log: Pick<Log, 'warn'>;
}

/**
 * Writes it anew and answers its path; `undefined` when a push cannot be closed one by one (too many repositories, no private folder, Git's
 * settings unreadable). Asked at each start that needs it and when a project changes: a running ferret's Git reads the file at every command.
 */
export function closedPushSettings(
  folder: Pick<RunFolder, 'path' | 'isPrivate' | 'publish'>,
  projects: () => Promise<readonly ProjectInfo[]>,
  host: ClosedPushHost,
  git: () => Promise<TrustedLaunch>,
): () => Promise<string | undefined> {
  const rules = personPushRules(host.spawn, git, () => host.paths.home());
  return async () => {
    try {
      const { host: github } = forgeFor('github');
      const text = closedPushes(linkedRepositories(await projects(), github), await rules(), github);
      if (text === undefined || !(await folder.isPrivate())) return undefined;
      await folder.publish(FILE, text, 0o600);
      return `${folder.path}/${FILE}`;
    } catch {
      host.log.warn('git-accounts: the settings that close a push to a linked repository could not be written');
      return undefined;
    }
  };
}
