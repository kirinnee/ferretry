import type { KernelPorts, RouteHandler } from '@ferretry/kernel/contract';
import type { ProjectFolders } from '../../lib/ports.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { kernelBrowser } from '../folders/adapter.ts';
import type { FolderBrowser } from '../folders/port.ts';
import { dismissSuggestionRoute, scanSuggestionsRoute, suggestionsRoute } from './routes.ts';
import { suggestBound } from './bound.ts';
import { scanSuggestions, type SuggestScanDeps } from './scan.ts';
import { type FerretFolder, ProjectSuggestions } from './service.ts';
import { kernelSuggestionsStore } from './store.ts';
import { visiblePaths } from './visible.ts';

/** The kernel job that scans the home for suggestions: once after the daemon is up, and again whenever it is kicked. */
export const SUGGESTIONS_SCAN_JOB = 'projects-suggestions-scan';
/** The time one scan may take before it stops where it stands and says so. */
const SUGGESTIONS_SCAN_MS = 20_000;
/** The time the clean-up after a scan (forgetting remembered folders that are gone) may take. */
const SUGGESTIONS_CLEANUP_MS = 3_000;
/** The time the privacy pass over remembered folders may take inside an answer to a person, and how long a call already begun is waited for past it. */
const SUGGESTIONS_ANSWER_MS = 1_500;
const SUGGESTIONS_ANSWER_GRACE_MS = 250;

type Kernel = Pick<KernelPorts, 'roots' | 'paths' | 'spawn' | 'state' | 'clock' | 'jobs' | 'log'>;

/**
 * What a test replaces: the folder walk (a map of folders instead of a machine). A `heldBrowser` (the one the repository scan
 * was given) is the machine the walk and the privacy pass look at instead of the kernel's own.
 */
export type SuggestionsWalk = (
  deps: Pick<SuggestScanDeps, 'projects' | 'expired' | 'within'>,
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
  heldBrowser?: FolderBrowser,
  ferretFolders: () => Promise<readonly FerretFolder[]> = async () => [],
) {
  const browser = walk === undefined ? (heldBrowser ?? kernelBrowser(kernel)) : undefined;
  const suggestions = new ProjectSuggestions({
    store: kernelSuggestionsStore(kernel.state),
    machine: folders,
    tempRoots: () => folders.tempRoots(),
    ferretFolders,
    projects: () => registry.list(),
    scan: async (projects, bound) => {
      const deps = {
        projects: projects.map(project => ({
          path: project.path,
          ...(project.git === undefined ? {} : { commonDirectory: project.git.commonDirectory }),
        })),
        expired: bound.expired,
        within: bound.within,
      };
      return walk === undefined ? await scanSuggestions({ ...deps, browser: browser! }) : await walk(deps);
    },
    bound: (signal, work) =>
      work === 'answer'
        ? suggestBound(kernel.clock, signal, SUGGESTIONS_ANSWER_MS, SUGGESTIONS_ANSWER_GRACE_MS)
        : suggestBound(kernel.clock, signal, work === 'scan' ? SUGGESTIONS_SCAN_MS : SUGGESTIONS_CLEANUP_MS),
    // The remembered and put-off folders are judged by the folder explorer's privacy policy on their REAL paths. A test that
    // replaces the walk has no machine, so it has nothing to judge against.
    visible: async (paths, outsideHome, bound) =>
      browser === undefined ? new Set(paths) : await visiblePaths(browser, paths, outsideHome, bound),
    isDirectory: path => folders.isDirectory(path),
    home: () => folders.home(),
    now: () => kernel.clock.now(),
    requestRun: () => kernel.jobs.kick(SUGGESTIONS_SCAN_JOB),
  });
  kernel.jobs.add({
    id: SUGGESTIONS_SCAN_JOB,
    schedule: { onceAfterStart: true },
    lane: 'worker',
    run: async signal => {
      try {
        await suggestions.runScan(signal);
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
