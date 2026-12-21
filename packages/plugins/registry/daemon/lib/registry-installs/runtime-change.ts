/** The final write shape: a profile may receive either component; storage without a profile is MCP only. */
import type { RegistryInstallChange } from '../../../contract/items/index.ts';
import type { RegistryInstallTarget } from '../boundary.ts';
import { RegistryInstallRefusalError } from './ports.ts';

export function runtimeInstallChange(
  base: Omit<RegistryInstallChange, 'component' | 'profile' | 'storeOnly'>,
  component: RegistryInstallChange['component'],
  target: Extract<RegistryInstallTarget, { scope: 'runtime' | 'machine' }>,
): RegistryInstallChange {
  if (target.scope === 'runtime') return { ...base, component, profile: target.profile };
  if (component.kind === 'mcp') return { ...base, component, storeOnly: true };
  throw new RegistryInstallRefusalError(
    'registry_not_installable',
    'Only an MCP setup may be stored without a profile.',
  );
}
