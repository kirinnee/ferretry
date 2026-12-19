import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectId } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { keepScan } from './routes.ts';
import type { ScanDeps } from './scan.ts';

/** The kernel job that rescans the set-up projects once after the daemon starts. */
export const REPO_RESCAN_JOB = 'projects-repos-rescan';
/** The most projects one boot rescan walks, and how long one project's walk may take: a boot must never hold the machine. */
const MAX_BOOT_RESCANS = 200;
const BOOT_RESCAN_MS = 20_000;

/** There is nobody to ask at boot: a project outside the home is left as it was, never scanned on nobody's say-so. */
const nobodyAsked = async (): Promise<void> => {
  throw new ApiError(403, 'no caller to decide', 'forbidden');
};

/**
 * Rescans every project that was ever scanned (it has repositories on its record), one after another, so a project set up before
 * the record held every clone and git directory of a repository (`checkoutPaths`, `commonDirectories`) gets them without anyone
 * opening its repository list. Bounded ({@link MAX_BOOT_RESCANS} projects, {@link BOOT_RESCAN_MS} each), archived projects are
 * left alone, and one that fails is skipped. Answers how many projects it walked.
 */
export async function rescanSetUpProjects(deps: {
  readonly registry: ProjectRegistry;
  readonly scan: ScanDeps;
  readonly listChanged: (id: ProjectId) => void;
  readonly aborted: () => boolean;
  readonly now: () => number;
}): Promise<number> {
  const due = (await deps.registry.list())
    .filter(project => project.archivedAt === undefined && (project.repos ?? []).length > 0)
    .slice(0, MAX_BOOT_RESCANS);
  let walked = 0;
  for (const project of due) {
    if (deps.aborted()) break;
    const started = deps.now();
    const bounded: ScanDeps = { ...deps.scan, expired: () => deps.aborted() || deps.now() - started >= BOOT_RESCAN_MS };
    try {
      // A walk cut short by the clock is dropped whole: a partial view of a big project would replace a saved row with a
      // smaller one (fewer clones in its identity), and boot is when the machine is busiest.
      await keepScan(
        deps.registry,
        bounded,
        deps.listChanged,
        project,
        nobodyAsked,
        undefined,
        undefined,
        result => result.truncatedBy === 'time' || bounded.expired?.() === true,
      );
      walked++;
    } catch {
      // A project that cannot be read now keeps its record; the next boot (or opening its list) tries again.
    }
  }
  return walked;
}

/** Registers the one-off boot rescan as a kernel job (it never runs while the plugin is being built). */
export function rescanJob(
  kernel: Pick<KernelPorts, 'jobs' | 'log'>,
  registry: ProjectRegistry,
  scan: ScanDeps,
  listChanged: (id: ProjectId) => void,
): void {
  kernel.jobs.add({
    id: REPO_RESCAN_JOB,
    schedule: { onceAfterStart: true },
    lane: 'worker',
    run: async signal => {
      try {
        await rescanSetUpProjects({
          registry,
          scan,
          listChanged,
          aborted: () => signal.aborted,
          now: () => performance.now(),
        });
      } catch (error) {
        kernel.log.warn('the boot rescan of the project repositories failed', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
      }
    },
  });
}
