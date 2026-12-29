/** The daemon's own look at the root of a project: which folder it really is, and which one of all that may ever stand under that name. */
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatYes } from '@ferretry/plugin-acp/contract';

/** A disk gives the number of a removed folder to the next one, so the time of its birth stands beside it. */
const which = async (path: string): Promise<string | undefined> => {
  const there = await lstat(path, { bigint: true }).catch(() => undefined);
  return there === undefined || there.birthtimeNs === 0n ? undefined : `${there.dev} ${there.ino} ${there.birthtimeNs}`;
};

/** `undefined`: a link leads there, no repository begins there, or the disk cannot tell one folder from the next. */
export async function projectAt(folder: string): Promise<ChatYes | undefined> {
  if ((await realpath(folder).catch(() => undefined)) !== folder) return undefined;
  const [root, repository] = await Promise.all([which(folder), which(join(folder, '.git'))]);
  return root === undefined || repository === undefined ? undefined : { folder, mark: `${root} ${repository}` };
}
