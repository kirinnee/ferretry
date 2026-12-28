import { type Instant, milliseconds } from '@ferretry/std';
import { kernelBrowser, type ReadingKernel } from '../folders/adapter.ts';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { buildProjectIndex, type ProjectIndex, type ProjectIndexLimits } from './build.ts';
import { prepareListing } from './listing.ts';
import { kernelGit, kernelPins } from './pins.ts';

/** How one project folder becomes an index; `patient`: nobody waits for it, so it may take longer. */
export type BuildIndex = (
  path: string,
  holdSlot: (work: Promise<unknown>) => void,
  patient: boolean,
) => Promise<ProjectIndex>;

/**
 * The ONE way a folder is listed, for the daemon and for the list program beside it: the same private places, the same Git
 * questions and the same names left out. Only the limits differ.
 */
export function indexer(
  kernel: ReadingKernel & Pick<KernelPorts, 'clock'>,
  limits: { readonly first: ProjectIndexLimits; readonly patient: ProjectIndexLimits },
): BuildIndex {
  const breathe = () => new Promise<void>(done => void kernel.clock.after(milliseconds(0), done));
  return async (path, holdSlot, patient) => {
    const index = await buildProjectIndex(path, {
      holdSlot,
      limits: patient ? limits.patient : limits.first,
      pins: kernelPins(kernel, kernelBrowser(kernel)),
      git: kernelGit(kernel),
      nowMs: () => kernel.clock.nowMs(),
      breathe,
      instant: () => new Date(kernel.clock.nowMs()).toISOString() as Instant,
    });
    await prepareListing(index.files, index.base, breathe);
    return index;
  };
}
