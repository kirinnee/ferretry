import type { CallerGovernance } from '@ferretry/core-gate/contract';
import type {
  RegistryRuntimeTarget,
  RegistryProfileTarget,
  RegistryInstallChange,
} from '../../contract/items/index.ts';
export type { FreshStepUpContext } from '../../contract/items/index.ts';
import type { FreshStepUpContext } from '../../contract/items/index.ts';
/** Today's installer calls, routed to the provider of the named kind. */
export interface ItemRuntime {
  mcpUse?(name: string): Promise<import('../../contract/wire/index.ts').RegistryMcpUse>;
  runtimes(): Promise<{ readonly runtimes: readonly RegistryRuntimeTarget[] }>;
  profiles(): Promise<{ readonly profiles: readonly RegistryProfileTarget[] }>;
  storedComponent(kind: 'mcp' | 'skills', name: string): Promise<unknown>;
  propose(change: {
    readonly kind: 'component.remove';
    readonly componentKind: 'mcp' | 'skills';
    readonly name: string;
    readonly removeFromProfiles: true;
  }): Promise<{ readonly id: string }>;
  apply(id: string, governance: CallerGovernance | undefined, fresh: FreshStepUpContext): Promise<unknown>;
  installRegistryItem(
    change: RegistryInstallChange,
    governance: CallerGovernance | undefined,
  ): Promise<{ readonly component: unknown }>;
}
