/** The `gh` of this computer as the daemon half uses it: which program a run starts, and when Ferretry's own is fetched. */
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_CODES, type GhProgram, GhProgramEndpoints } from '../../../contract/index.ts';
import { ghLocator, type GhLocatorPorts, trustedGh } from '../../lib/gh-locator.ts';
import type { GhPin } from '../../lib/gh-release.ts';
import { ghShimLaunchParts } from '../gh-shim/parts.ts';
import { OwnGh } from './own-gh.ts';

const NOT_YET =
  'This computer has no gh yet. Ferretry fetches it by itself once a project is linked to a GitHub account. Do not install gh yourself; use git meanwhile.';

export function hostGh(
  kernel: Pick<KernelPorts, 'clock' | 'fetch' | 'lifecycle' | 'log' | 'roots' | 'spawn'>,
  ports: GhLocatorPorts,
  projects: { current(): Pick<ProjectsApi, 'list'> | undefined },
  pin?: GhPin,
) {
  const own = new OwnGh(kernel, pin);
  const trusted = trustedGh(ports);
  kernel.lifecycle.onStop(() => own.stop());
  const linked = async (): Promise<boolean> =>
    ((await projects.current()?.list()) ?? []).some(project => (project.accounts ?? []).length > 0);
  /** Fetches it where a project is linked and the computer has none of its own. Never throws. */
  const needed = async (): Promise<void> => {
    try {
      if ((await linked()) && !(await trusted())) await own.need();
    } catch {
      kernel.log.warn('git-accounts: whether gh is needed could not be told');
    }
  };
  const seen = async (): Promise<GhProgram> => {
    try {
      return (await trusted()) ? { state: 'here' } : await own.state();
    } catch {
      return { state: 'unknown' };
    }
  };
  return {
    /** The `gh` that gets a token: the computer's own, else ours. */
    program: ghLocator(ports, {
      program: async () => {
        // `gh --version` in a folder of no linked project is no reason to download anything.
        if (await linked()) return await own.program();
        throw new ApiError(403, NOT_YET, GIT_ACCOUNT_CODES.invalidRequest);
      },
    }),
    needed,
    /** The shim of every ferret's launch. One in a linked project sets the download going, never waits for it, and is told when it did not work. */
    launchParts: (
      folders: Parameters<typeof ghShimLaunchParts>[0],
      needsGithub: Parameters<typeof ghShimLaunchParts>[1],
      closeConfig: Parameters<typeof ghShimLaunchParts>[2],
    ) =>
      ghShimLaunchParts(folders, needsGithub, closeConfig, async () => {
        await needed();
        return (await seen()).state === 'failed' ? own.words() : undefined;
      }),
    routes: serveEndpoints(GhProgramEndpoints, {
      program: seen,
      again: async () => {
        if (!(await trusted())) await own.again();
        return await seen();
      },
    }),
  };
}
