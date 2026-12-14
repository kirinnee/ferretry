import type { KernelPorts, RouteHandler } from '@ferretry/kernel/contract';
import type { ProjectFolders } from '../../lib/ports.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { kernelBrowser } from '../folders/adapter.ts';
import { dismissSuggestionRoute, scanSuggestionsRoute, suggestionsRoute } from './routes.ts';
import { scanSuggestions, type SuggestScanDeps } from './scan.ts';
import { ProjectSuggestions } from './service.ts';
import { kernelSuggestionsStore } from './store.ts';

/** The kernel job that scans the home for suggestions: once after the daemon is up, and again whenever it is kicked. */
export const SUGGESTIONS_SCAN_JOB = 'projects-suggestions-scan';
/** The time one scan may take before it stops where it stands and says so. */
const SUGGESTIONS_SCAN_MS = 20_000;

type Kernel = Pick<KernelPorts, 'roots' | 'paths' | 'spawn' | 'state' | 'clock' | 'jobs' | 'log'>;

/** What a test replaces: the folder walk (a map of folders instead of a machine). */
export type SuggestionsWalk = (
  deps: Pick<SuggestScanDeps, 'projects' | 'expired'>,
) => ReturnType<typeof scanSuggestions>;

/**
 * Suggested projects: a bounded scan of the home for folders that hold repositories, kept in memory, and the folders ferrets
 * started in and the ones put off, kept in a file. The scan is a kernel job (never run while the plugin is being built);
 * nothing here registers a project.
 */
export function suggestionsFeature(
  kernel: Kernel,
  registry: ProjectRegistry,
  folders: ProjectFolders,
  walk?: SuggestionsWalk,
) {
  const browser = walk === undefined ? kernelBrowser(kernel) : undefined;
  const suggestions = new ProjectSuggestions({
    store: kernelSuggestionsStore(kernel.state),
    projects: () => registry.list(),
    scan: async projects => {
      const deadline = kernel.clock.nowMs() + SUGGESTIONS_SCAN_MS;
      const deps = {
        projects: projects.map(project => ({
          path: project.path,
          ...(project.git === undefined ? {} : { commonDirectory: project.git.commonDirectory }),
        })),
        expired: () => kernel.clock.nowMs() >= deadline,
      };
      return walk === undefined ? await scanSuggestions({ ...deps, browser: browser! }) : await walk(deps);
    },
    isDirectory: path => folders.isDirectory(path),
    home: () => folders.home(),
    now: () => kernel.clock.now(),
    requestRun: () => kernel.jobs.kick(SUGGESTIONS_SCAN_JOB),
  });
  kernel.jobs.add({
    id: SUGGESTIONS_SCAN_JOB,
    schedule: { onceAfterStart: true },
    lane: 'worker',
    run: async () => {
      try {
        await suggestions.runScan();
      } catch (error) {
        // A failed scan keeps the last good answer; the sentence is ours (a path or an error text is not logged).
        kernel.log.warn('the project suggestion scan failed', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    },
  });
  const routes: Readonly<
    Record<
      'GET /v1/projects/suggestions' | 'POST /v1/projects/suggestions/scan' | 'POST /v1/projects/suggestions/dismiss',
      RouteHandler
    >
  > = {
    'GET /v1/projects/suggestions': suggestionsRoute(suggestions),
    'POST /v1/projects/suggestions/scan': scanSuggestionsRoute(suggestions),
    'POST /v1/projects/suggestions/dismiss': dismissSuggestionRoute(suggestions),
  };
  return { suggestions, routes };
}
