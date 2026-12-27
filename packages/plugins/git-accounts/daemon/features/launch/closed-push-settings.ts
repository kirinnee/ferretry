/** The Git settings file that closes a push to every linked repository of this computer (`lib/closed-pushes.ts`): one file for all ferrets. */
import type { KernelPorts, Log } from '@ferretry/kernel/contract';
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { personGit } from '../../adapters/push-rules.ts';
import { forgeFor } from '../../forges/index.ts';
import { CLOSED_PUSHES_FILE, closedPushes, linkedRepositories, openTransports } from '../../lib/closed-pushes.ts';
import type { TrustedLaunch } from '../../lib/program-locator.ts';

export interface ClosedPushHost {
  readonly spawn: Pick<KernelPorts['spawn'], 'run'>;
  readonly paths: Pick<KernelPorts['paths'], 'home'>;
  readonly log: Pick<Log, 'warn'>;
}

/**
 * Writes it anew and answers its path; `undefined` when a push cannot be closed one by one (too many repositories, no private folder, Git's
 * settings unreadable, Projects not there to ask): the file then stays as it is. One writer after the other, so the newest list lands last. Asked at each start that needs it and when a project changes: a running ferret's Git reads the file at every command.
 */
export function closedPushSettings(
  folder: Pick<RunFolder, 'path' | 'isPrivate' | 'publish'>,
  /** `undefined`: Projects cannot be asked, which is not "there are none". */
  projects: () => Promise<readonly ProjectInfo[] | undefined>,
  host: ClosedPushHost,
  git: () => Promise<TrustedLaunch>,
): () => Promise<string | undefined> {
  const person = personGit(host.spawn, git, () => host.paths.home());
  const write = async (): Promise<string | undefined> => {
    try {
      const all = await projects();
      if (all === undefined) { require('node:fs').writeFileSync('/tmp/flor-debug', 'no projects'); return undefined; }
      const { host: github } = forgeFor('github');
      const own = await person();
      const text = closedPushes(linkedRepositories(all, github), own.rules, github);
      require('node:fs').writeFileSync('/tmp/flor-debug', JSON.stringify([folder.path, all.length, text?.length, own.rules.length, await folder.isPrivate()]));
      if (text === undefined || !(await folder.isPrivate())) return undefined;
      await folder.publish(CLOSED_PUSHES_FILE, openTransports(own) + text, 0o600);
      return `${folder.path}/${CLOSED_PUSHES_FILE}`;
    } catch (error) {
      host.log.warn('git-accounts: the settings that close a push to a linked repository could not be written', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      require('node:fs').writeFileSync('/tmp/flor-debug', String((error as Error).stack));
      return undefined;
    }
  };
  let turn: Promise<string | undefined> = Promise.resolve(undefined);
  return () => (turn = turn.then(write));
}
