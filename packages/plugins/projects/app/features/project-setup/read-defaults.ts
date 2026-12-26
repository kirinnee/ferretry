/**
 * WHAT THE DEFAULTS STEP READS (B5-19 S10): the runtimes catalog and the machine's default, the machine's permission mode for
 * a harness, the worktree root, the project's saved runtime, and the checkouts Git lists that Ferretry has no record of.
 * Each is its own call so one that fails says so on its own and never hides the others.
 */
import { z } from 'zod';
import { loginsFrom, WITH_NAMES } from '@ferretry/plugin-runtimes/contract';
import { WorktreeListResponseSchema } from '@ferretry/core-ferrets/contract';
import type { ProjectInfo } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import { readProjectSettings } from '../../lib/settings-api.ts';
import { readRepoWorktrees, worktreeSources } from '../worktrees/worktrees-api.ts';
import { cannotAdopt, isStray } from '../worktrees/project-worktrees.tsx';
import { PERMISSION_FILES, type PermissionMode, permissionModeOf, readCatalog } from './defaults-model.ts';

const FileViewSchema = z.looseObject({ exists: z.boolean(), text: z.string() });
const MachineSchema = z.looseObject({ defaultRuntime: z.string().nullable().optional() });

/** The runtimes catalog and the name of the machine's default runtime (`undefined` when it names none). */
export const readRuntimes = async (client: ProjectsClient, signal?: AbortSignal) => {
  const call = signal === undefined ? { quiet: true as const } : { quiet: true as const, signal };
  const [catalog, machine, logins] = await Promise.all([
    // The names the owner gave are sent only to a reader that asks, and this one names the runtimes.
    client.call<unknown>('GET /v1/runtimes', { ...call, query: WITH_NAMES }).then(readCatalog),
    client.call<unknown>('GET /v1/runtimes/machine', call).then(
      answer => MachineSchema.safeParse(answer).data?.defaultRuntime ?? undefined,
      () => undefined,
    ),
    // Logins' list, read loosely and only for names: a read that fails names every runtime from the runtime itself.
    client.call<unknown>('GET /v1/logins', call).then(loginsFrom, () => undefined),
  ]);
  if (catalog === undefined) throw new Error('The daemon answered with a runtimes list this screen cannot read.');
  return { catalog, machineDefault: machine, logins };
};

/** The runtime this project already names (`''` for none): a file this screen cannot read says so, as the settings API words it. */
export const readSavedRuntime = async (client: ProjectsClient, projectId: string): Promise<string> =>
  (await readProjectSettings(client, projectId)).settings.defaults?.runtime ?? '';

/** The machine's permission mode for a harness; `undefined` for a harness with no file here or a file that cannot be read. */
export const readPermission = async (client: ProjectsClient, harness: string): Promise<PermissionMode | undefined> => {
  const file = PERMISSION_FILES[harness];
  if (file === undefined) return undefined;
  const view = FileViewSchema.parse(await client.call('GET /v1/config/file', { query: { path: file }, quiet: true }));
  return view.exists ? permissionModeOf(view.text) : 'skip';
};

/** Where managed worktrees live (`undefined` when the daemon has none configured). */
export const readManagedRoot = async (client: ProjectsClient): Promise<string | undefined> =>
  WorktreeListResponseSchema.parse(await client.call('GET /v1/worktrees', { quiet: true })).managedRoot;

/** One checkout Git lists and Ferretry holds no record of; `why` is set when the daemon would refuse to adopt it. */
export interface Stray {
  readonly path: string;
  readonly why?: string;
}

/** The checkouts of the project's repos that could be adopted (or say why they cannot). */
export const readStrays = async (client: ProjectsClient, project: ProjectInfo): Promise<readonly Stray[]> => {
  const lists = await Promise.all(worktreeSources(project).map(source => readRepoWorktrees(client, source)));
  return lists.flatMap(list =>
    list.worktrees.filter(isStray).map((row): Stray => {
      const why = cannotAdopt(row);
      return why === undefined ? { path: row.path } : { path: row.path, why };
    }),
  );
};
