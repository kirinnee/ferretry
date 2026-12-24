import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { agentControlRefusal, ApiError, type FerretId } from '@ferretry/kernel/contract';
import type { UsesHandle } from '@ferretry/kernel/manifest';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import type { BrowsersApi } from '@ferretry/plugin-browsers/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { IdentityKeySchema } from '../../contract/routes/identity-links.ts';
import { stampedProjectOf } from '../lib/sign-in-grants/rules.ts';
import type { ProjectInfo } from '../lib/sign-in-context.ts';

/**
 * WHAT ACCOUNTS READS ABOUT WHERE A FERRET WORKS (I184), each from the plugin that owns it and each total: a plugin that
 * is off, or a read that fails, says nothing, and the caller does exactly what it does today without it (a page by name
 * is refused; a session orders by the site lines alone, never a lost card).
 */

/**
 * The address of the page `name` that `ferret` holds (`scheme://host[:port]`), or `undefined` (Browsers off or offering
 * none, no such page, a page that is a person's or held, a page with no web address).
 *
 * THE ADDRESS IS BROWSERS' TO GIVE, and gated there on the ferret's "What agents may control › Browsers" switch (#42 SF2):
 * Browsers refuses with `agentControlRefusal('browser')` while it is off, and that refusal is PASSED THROUGH here, never
 * swallowed, so `account_hint {name}` says why. There is no check in Accounts, and no address is ever read from `pagesOf`
 * (which asks no switch). Only a refusal is let through: any other failure is "no address".
 */
export async function pageAddressOf(
  browsers: UsesHandle<BrowsersApi>,
  ferret: string,
  name: string,
): Promise<string | undefined> {
  const api = browsers.current();
  if (api?.pageAddressOf === undefined) return undefined;
  try {
    return await api.pageAddressOf(ferret as FerretId, name);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403 && error.message === agentControlRefusal('browser'))
      throw error;
    return undefined;
  }
}

/**
 * The folder a ferret was started in, as its REAL path (Ferrets resolves it through its fenced `work` root and answers
 * nothing for a folder swapped for a symlink elsewhere, a failed resolve or an unknown ferret), or `undefined`.
 */
export async function workFolderOf(ferrets: UsesHandle<FerretsApi>, ferret: string): Promise<string | undefined> {
  const place = await ferrets
    .current()
    ?.workFolder(ferret as FerretId)
    .catch(() => undefined);
  return place?.folder;
}

/**
 * The board a ferret was STAMPED with at its start, as Ferrets' own record keeps it (`FerretSummary.projectId`, resolved
 * once at start and kept), for a standing rule scoped to a project: never a value from the request, the page or the ferret,
 * and never the board the Board resolves from the folder when none was stamped. `undefined` for an unfiled or unknown
 * ferret, a record from before boards existed, Ferrets off or a read that fails, so the rule does not fill and the
 * person is asked.
 */
export async function stampedProjectOfFerret(
  ferrets: UsesHandle<FerretsApi>,
  ferret: string,
): Promise<string | undefined> {
  return await stampedProjectOf(
    {
      read: async sessionId => {
        const record = await ferrets.current()?.get(sessionId as FerretId);
        return record?.folder === undefined ? null : { cwd: record.folder, projectId: record.projectId };
      },
    },
    ferret,
  );
}

/**
 * The ferret an owner's own card goes on when the request named none (today's `mostRecentLiveSession`): the most
 * recently active ferret that has not ended. `undefined` when none runs, which the caller says out loud.
 */
export async function ownerFerretOf(ferrets: UsesHandle<FerretsApi>): Promise<string | undefined> {
  const listed = await ferrets
    .current()
    ?.list()
    .catch(() => undefined);
  const live = (listed ?? []).filter(each => each.state !== 'stopped');
  live.sort((a, b) => (a.stateAt === b.stateAt ? a.id.localeCompare(b.id) : b.stateAt.localeCompare(a.stateAt)));
  return live[0]?.id;
}

/** A ferret's name for the owner's words ("Willow"), or `undefined` when Ferrets is off or cannot say. Total. */
export const ferretNameOf =
  (ferrets: UsesHandle<FerretsApi>) =>
  async (ferret: string): Promise<string | undefined> => {
    try {
      return (await ferrets.current()?.get(ferret as FerretId))?.name;
    } catch {
      return undefined;
    }
  };

/**
 * The board a ferret works on, from the Board (today's `projectOf(session)`): its project id (`unfiled` only when the
 * Board itself answers it). `undefined` when the Board is off, offers no `projectOf` or the read fails, so the caller
 * orders by the site lines alone (today's behaviour) and never borrows a folder default.
 */
export async function boardProjectOf(board: UsesHandle<BoardApi>, ferret: string): Promise<string | undefined> {
  return await board
    .current()
    ?.projectOf?.(ferret as FerretId)
    .catch(() => undefined);
}

/** The registered projects (their ids and names), or none when Projects is off or cannot be read. */
export async function registeredProjects(projects: UsesHandle<ProjectsApi>): Promise<readonly ProjectInfo[]> {
  const listed = await projects
    .current()
    ?.list()
    .catch(() => undefined);
  return (listed ?? []).map(each => ({ id: each.id, name: each.name }));
}

/** The browser profile a ferret signs in from when its project names none: the built-in `agent` identity. */
export const DEFAULT_SIGN_IN_PROFILE = 'agent';

/**
 * The browser profile `ferret` signs in from: its board project's home profile (`ProjectsApi.homeProfileOf`, W1-1), else the
 * machine's default. Total: Projects off, a project that names none, a port that has no `homeProfileOf` yet (W1-1 unmerged),
 * an Unfiled ferret, a name that is not a profile key and a failed read all answer the default, never a throw.
 */
export async function homeProfileOfFerret(
  board: UsesHandle<BoardApi>,
  projects: UsesHandle<ProjectsApi>,
  ferret: string,
): Promise<string> {
  const project = await boardProjectOf(board, ferret);
  const api = projects.current() as
    | (ProjectsApi & { homeProfileOf?: (id: string) => Promise<string | undefined> })
    | undefined;
  if (project === undefined || project === 'unfiled' || api?.homeProfileOf === undefined)
    return DEFAULT_SIGN_IN_PROFILE;
  const named = await api.homeProfileOf(project).catch(() => undefined);
  const parsed = IdentityKeySchema.safeParse(named);
  return parsed.success ? parsed.data : DEFAULT_SIGN_IN_PROFILE;
}
