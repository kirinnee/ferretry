import type { KernelPorts } from '@ferretry/kernel/contract';
import { rootNeutralFolders } from '../../adapters/neutral-folder.ts';
import type { NeutralMachine } from '../../lib/catalog/neutral-entry.ts';

/**
 * This machine, as the neutral launch needs it: an empty folder under this plugin's own `downloads` root, the person's own home,
 * the daemon's PATH, and the kernel's neutral-launch facts (the absolute `env`, the daemon's ordinary variables).
 */
export function neutralMachine(kernel: Pick<KernelPorts, 'roots' | 'paths' | 'hostFacts'>): NeutralMachine {
  return {
    folder: rootNeutralFolders(() => kernel.roots.root('downloads')),
    home: () => kernel.paths.home(),
    path: () => kernel.hostFacts.launchGuard().searchPath,
    facts: async () => await kernel.hostFacts.neutralLaunch(),
    platform: () => kernel.hostFacts.platform,
  };
}
