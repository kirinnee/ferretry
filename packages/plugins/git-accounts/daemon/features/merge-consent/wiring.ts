/**
 * The merge grants' wiring (point 21): how the grant store, the route table and the `ferrets.changed` cleanup meet the
 * Ferrets and Projects ports. It lives here and not in `daemon/index.ts`, which a feature does not grow: index.ts calls
 * `mergeGrantWiring` once and spreads what it returns.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ProjectsApi, ProjectId } from '@ferretry/plugin-projects/contract';
import type { StatePort } from '@ferretry/kernel/contract';
import { accountForFolder, type CommonDirectory } from '../../lib/account-for-folder.ts';
import { mergeGrantRoutes } from './grant-routes.ts';
import { type Lineage, MergeGrants, type SessionStanding } from './grants.ts';

export interface MergeGrantPorts {
  readonly state: StatePort;
  /** The kernel's clock, as an ISO instant. */
  readonly now: () => string;
  /** Ferrets, when it is bound: `undefined` while it is off or not built yet. */
  readonly ferrets: () => Pick<FerretsApi, 'get' | 'list' | 'rosterComplete' | 'resolve' | 'workFolder'> | undefined;
  readonly projects: () => Pick<ProjectsApi, 'list' | 'find'> | undefined;
  readonly commonDirectory: CommonDirectory;
  /** The owner's home folder (a project there or above is the home project: the ownership table ranks its scan last). */
  readonly home?: () => Promise<string>;
}

export function mergeGrantWiring(ports: MergeGrantPorts) {
  const ferrets = ports.ferrets;
  const lineage = async (ferret: string): Promise<Lineage> => {
    const found = await ferrets()?.get(ferret as never);
    if (found === undefined) return { kind: 'unknown' };
    if (found.parent === undefined) return { kind: 'lead' };
    const lead = await ferrets()?.get(found.parent as never);
    return { kind: 'helper', lead: lead?.name ?? found.parent };
  };
  // The roster leaves an archived ferret out and a removed one is not there at all; a Ferrets that is off or cannot
  // answer is `unknown`, never "live". `list()` never waits for the load, and every plugin's `beforeListen` runs at once,
  // so at boot a live lead is missing from it: until `rosterComplete()` says the roster is whole (and a provider that
  // cannot say counts as not whole), nobody is `gone`, so the boot sweep deletes nothing and a merge in that window
  // falls back to the owner's ask.
  const session = async (ferret: string): Promise<SessionStanding> => {
    const api = ferrets();
    if (api === undefined) return 'unknown';
    try {
      if ((await api.rosterComplete?.()) !== true) return 'unknown';
      const found = (await api.list()).find(each => each.id === ferret);
      return found === undefined ? 'gone' : found.state === 'stopped' ? 'stopped' : 'live';
    } catch {
      return 'unknown';
    }
  };
  const grants = new MergeGrants({ state: ports.state, lineage, session, now: ports.now });
  const routes = mergeGrantRoutes({
    grants,
    resolve: async reference => (await ferrets()?.resolve(reference)) ?? { kind: 'unknown' },
    projectOf: async ferret => {
      const folder = (await ferrets()?.workFolder(ferret as never))?.folder;
      if (folder === undefined) return undefined;
      const found = await accountForFolder(
        folder,
        (await ports.projects()?.list()) ?? [],
        () => true,
        ports.commonDirectory,
        await ports.home?.(),
      );
      return found?.project;
    },
    projectExists: async id => (await ports.projects()?.find(id as ProjectId)) !== undefined,
  });
  return {
    lineage,
    grants,
    routes,
    /** A session that left memory for good (archived, removed) takes its merge grant with it: the fast path. */
    onFerretsChanged: (payload: unknown): void => {
      const change = payload as { ferret: string; gone?: true };
      if (change.gone === true) void grants.forget(change.ferret).catch(() => undefined);
    },
    /** The durable counterpart of that event, at boot: a cleanup an event lost in a crash is done here. */
    sweep: (): void => void grants.sweep().catch(() => undefined),
  };
}
