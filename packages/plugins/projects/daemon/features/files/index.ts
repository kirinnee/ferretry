import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { KernelPorts, RouteHandler } from '@ferretry/kernel/contract';
import { type Instant, milliseconds } from '@ferretry/std';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { kernelBrowser } from '../folders/adapter.ts';
import {
  buildProjectIndex,
  DEFAULT_PROJECT_INDEX_LIMITS,
  PATIENT_PROJECT_INDEX_LIMITS,
  type ProjectIndex,
} from './build.ts';
import { ProjectIndexCache } from './cache.ts';
import { prepareListing } from './listing.ts';
import { kernelGit, kernelPins, placeOf } from './pins.ts';
import { FilesRefresh } from './refresh.ts';
import { type FilePlace, fileContentRoute, filesRescanRoute, filesRoute, filesStatusRoute } from './routes.ts';

/** How long the privacy look at the folders on the way to one file may take. */
const CONTENT_LOOK_MS = 5_000;

/** What a test replaces: how one project folder becomes an index. The real one reads through the kernel's `imports` root. */
export interface FileIndexDeps {
  readonly build: (path: string, holdSlot: (work: Promise<unknown>) => void, patient: boolean) => Promise<ProjectIndex>;
  /** Where a registered path really is (its home, what it resolves to); a test with no disk names its own. The real one asks the kernel. */
  readonly place?: FilePlace;
}

/**
 * The three routes of a project's file finder (&F6061 U5), over one in-memory cache per daemon, and the `refresh` that
 * marks that cache out of date (&F6061 U6). `folderOf` says where a ferret works (none: no early refresh).
 */
export function filesRoutes(
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'spawn' | 'clock'>,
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
  const build =
    deps?.build ??
    (async (path: string, holdSlot: (work: Promise<unknown>) => void, patient: boolean) => {
      const breathe = () => new Promise<void>(done => void kernel.clock.after(milliseconds(0), done));
      const index = await buildProjectIndex(path, {
        holdSlot,
        limits: patient ? PATIENT_PROJECT_INDEX_LIMITS : DEFAULT_PROJECT_INDEX_LIMITS,
        pins: kernelPins(kernel, kernelBrowser(kernel)),
        git: kernelGit(kernel),
        nowMs: () => kernel.clock.nowMs(),
        breathe,
        instant: () => new Date(kernel.clock.nowMs()).toISOString() as Instant,
      });
      await prepareListing(index.files, index.base, breathe);
      return index;
    });
  const cache = new ProjectIndexCache(build, () => kernel.clock.nowMs());
  const place = deps?.place ?? placeOf(kernelBrowser(kernel));
  return {
    routes: {
      'GET /v1/projects/:id/files': filesRoute(registry, cache, place),
      'GET /v1/projects/:id/files/content': fileContentRoute(registry, cache, place, ferrets, () => {
        // One look at the folders is bounded by its own few seconds, as a build is by its own budget.
        const end = kernel.clock.nowMs() + CONTENT_LOOK_MS;
        return kernelPins(
          kernel,
          kernelBrowser(kernel),
        )({
          expired: () => kernel.clock.nowMs() >= end,
          remainingMs: () => Math.max(0, end - kernel.clock.nowMs()),
        });
      }),
      'GET /v1/projects/:id/files/status': filesStatusRoute(registry, cache, place),
      'POST /v1/projects/:id/files/rescan': filesRescanRoute(registry, cache, place),
    },
    refresh: new FilesRefresh(cache, {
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
