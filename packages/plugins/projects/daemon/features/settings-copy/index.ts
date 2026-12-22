import type { KernelPorts } from '@ferretry/kernel/contract';
import type { ProjectId } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { proposalClearRoute, proposalPutRoute, proposalReadRoute, type SettingsCopyDeps } from './routes.ts';
import { SettingsProposals } from './service.ts';

type Kernel = Pick<KernelPorts, 'state' | 'clock'>;

/**
 * Settings another machine proposed for a project, held until the owner applies or discards them: the three routes over the
 * held file, and what to do when a project goes away (settings waiting for a project that is gone have nobody to confirm them).
 */
export function settingsCopyFeature(kernel: Kernel, registry: ProjectRegistry, audited: SettingsCopyDeps) {
  const proposals = new SettingsProposals({
    state: kernel.state,
    now: () => kernel.clock.now(),
    newRevision: () => crypto.randomUUID(),
  });
  const routes = {
    'GET /v1/projects/:id/settings-proposal': proposalReadRoute(registry, proposals),
    'PUT /v1/projects/:id/settings-proposal': proposalPutRoute(registry, proposals, audited),
    'DELETE /v1/projects/:id/settings-proposal': proposalClearRoute(registry, proposals, audited),
  };
  return {
    routes,
    /** A project was removed: what was held for it goes too. A file that cannot be written now leaves it for the owner. */
    onRemoved: async (id: ProjectId): Promise<void> => {
      await proposals.clear(id).catch(() => undefined);
    },
  };
}
