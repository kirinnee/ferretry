/** The Git settings file that closes a push to every linked repository of this computer (`lib/closed-pushes.ts`): one file for all ferrets. */
import type { RunFolder } from '@ferretry/plugin-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { forgeFor } from '../../forges/index.ts';
import { closedPushes, linkedRepositories, type PushRule } from '../../lib/closed-pushes.ts';

const FILE = 'closed-pushes.gitconfig';

/**
 * Writes it anew and answers its path; `undefined` when a push cannot be closed one by one (too many repositories, no private folder). Asked at
 * each start that needs it and when a project changes: a running ferret's Git reads the file at every command.
 */
export const closedPushSettings =
  (
    folder: Pick<RunFolder, 'path' | 'isPrivate' | 'publish'>,
    projects: () => Promise<readonly ProjectInfo[]>,
    rules: () => Promise<readonly PushRule[]>,
  ): (() => Promise<string | undefined>) =>
  async () => {
    const { host } = forgeFor('github');
    const text = closedPushes(linkedRepositories(await projects(), host), await rules(), host);
    if (text === undefined || !(await folder.isPrivate())) return undefined;
    await folder.publish(FILE, text, 0o600);
    return `${folder.path}/${FILE}`;
  };
