import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, RouteHandler } from '@ferretry/kernel/contract';
import type { BusRequestId } from '@ferretry/kernel/contract/bus';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { kernelBrowser } from '../folders/adapter.ts';
import { REDUCED_PROJECT_INDEX_LIMITS } from './build.ts';
import { ProjectLists } from './beside.ts';
import { ProjectIndexCache } from './cache.ts';
import { type BuildIndex, indexer } from './indexer.ts';
import { heldLists } from './lists.ts';
import { type LookAtNames, lookAtNames, lookBudget } from './look.ts';
import { kernelPins, placeOf } from './pins.ts';
import { FilesRefresh } from './refresh.ts';
import { type FilePlace, fileContentRoute, filesRescanRoute, filesRoute, filesStatusRoute } from './routes.ts';
import type { ListsApi } from './wire.ts';

/** What a test replaces: how one project folder becomes an index. The real one reads through the kernel's `imports` root. */
export interface FileIndexDeps {
  readonly build: BuildIndex;
  /** The daemon's own look at the names of an answer; a test with no disk says what passes. */
  readonly look: LookAtNames;
  /** Where a registered path really is (its home, what it resolves to); a test with no disk names its own. The real one asks the kernel. */
  readonly place?: FilePlace;
}

/**
 * The three routes of a project's file finder (&F6061 U5), over the list program beside the daemon, and the `refresh`
 * that marks a project's list out of date (&F6061 U6). `folderOf` says where a ferret works (none: no early refresh).
 */
export function filesRoutes(
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'spawn' | 'clock' | 'hosted' | 'log'>,
  registry: ProjectRegistry,
  deps?: FileIndexDeps,
  folderOf: (ferret: string) => Promise<string | undefined> = async () => undefined,
  ferrets: () => Pick<FerretsApi, 'readProjectFileAsPerson'> | undefined = () => undefined,
): {
  readonly routes: Readonly<
    Record<
      | 'GET /v1/projects/:id/files'
      | 'GET /v1/projects/:id/files/content'
      | 'GET /v1/projects/:id/files/status'
      | 'POST /v1/projects/:id/files/rescan',
      RouteHandler
    >
  >;
  readonly refresh: FilesRefresh;
} {
  // The daemon's own lists: small, and used only while the list program does not answer.
  const cache = new ProjectIndexCache(
    deps?.build ?? indexer(kernel, { first: REDUCED_PROJECT_INDEX_LIMITS, patient: REDUCED_PROJECT_INDEX_LIMITS }),
    () => kernel.clock.nowMs(),
  );
  const lists = new ProjectLists({
    peer: () => kernel.hosted.peer<ListsApi>('work'),
    own: heldLists(cache),
    forgetOwn: key => cache.evict(key),
    newId: () => crypto.randomUUID() as BusRequestId,
    warn: sentence => kernel.log.warn(sentence),
  });
  const look = deps?.look ?? lookAtNames(kernel);
  const place = deps?.place ?? placeOf(kernelBrowser(kernel));
  return {
    routes: {
      'GET /v1/projects/:id/files': filesRoute(registry, lists, place, look),
      'GET /v1/projects/:id/files/content': fileContentRoute(registry, lists, place, ferrets, () =>
        kernelPins(kernel, kernelBrowser(kernel))(lookBudget(kernel.clock)),
      ),
      'GET /v1/projects/:id/files/status': filesStatusRoute(registry, lists, place, look),
      'POST /v1/projects/:id/files/rescan': filesRescanRoute(registry, lists, place, look),
    },
    refresh: new FilesRefresh(lists, {
      projects: async () =>
        (await registry.list()).flatMap(project => [
          project,
          ...(project.extraRepos ?? []).map(extra => ({ id: project.id, path: extra.path })),
        ]),
      folderOf,
      resolve: path => place.resolve(path),
    }),
  };
}
