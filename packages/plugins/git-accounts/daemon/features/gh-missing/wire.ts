/** The `gh` of this computer as the daemon half uses it: the program a run starts, and the one question when there is none. */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import { GIT_ACCOUNT_CODES, type GhProgram, GhProgramEndpoints } from '../../../contract/index.ts';
import { type GhLaunch, ghLocator, type GhLocatorPorts, ghSight, ProgramNotThere } from '../../lib/gh-locator.ts';
import { ghShimLaunchParts } from '../gh-shim/parts.ts';
import { GhQuestion, personWords } from './question.ts';

export function ghMissing(
  kernel: Pick<KernelPorts, 'clock' | 'identity' | 'lifecycle' | 'log'>,
  ports: GhLocatorPorts,
  asks: { current(): AsksApiV2 | undefined },
  projects: { current(): Pick<ProjectsApi, 'list'> | undefined },
) {
  const locate = ghLocator(ports);
  const sight = ghSight(ports);
  const question = new GhQuestion({
    asks: () => asks.current(),
    sight,
    linked: async () =>
      ((await projects.current()?.list()) ?? [])
        .filter(project => (project.accounts ?? []).length > 0)
        .map(project => project.id),
    computerName: () => kernel.identity.daemonName,
    clock: kernel.clock,
    failed: error =>
      kernel.log.warn('git-accounts: the question about a missing gh could not be asked or closed', {
        reason: error instanceof Error ? error.name : 'unknown',
      }),
  });
  kernel.lifecycle.onStop(() => question.stop());
  return {
    /** The `gh` that gets a token. Where there is none, a ferret reads what was asked of the person, and a person where to get it. */
    program: async (forFerret: boolean): Promise<GhLaunch> => {
      try {
        return await locate();
      } catch (error) {
        if (!(error instanceof ProgramNotThere) || error.program !== 'gh') throw error;
        const { elsewhere } = error;
        const words = forFerret
          ? await question.told({ here: false, ...(elsewhere === undefined ? {} : { elsewhere }) })
          : personWords(elsewhere);
        throw new ApiError(403, words ?? error.message, GIT_ACCOUNT_CODES.invalidRequest);
      }
    },
    /** The shim of every ferret's launch; in a linked project without `gh` it says so at the start. */
    launchParts: (
      folders: Parameters<typeof ghShimLaunchParts>[0],
      needsGithub: Parameters<typeof ghShimLaunchParts>[1],
      closeConfig: Parameters<typeof ghShimLaunchParts>[2],
    ) => ghShimLaunchParts(folders, needsGithub, closeConfig, () => question.told()),
    start: () => question.start(),
    projectsMoved: () => question.projectsMoved(),
    /** The same look a run makes; reading it raises no item. */
    routes: serveEndpoints(GhProgramEndpoints, {
      program: async (): Promise<GhProgram> => {
        const seen = await sight();
        if (seen === undefined) return { state: 'unknown' };
        return seen.here
          ? { state: 'here' }
          : { state: 'missing', ...(seen.elsewhere === undefined ? {} : { elsewhere: seen.elsewhere }) };
      },
    }),
  };
}
