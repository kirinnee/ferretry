import type { KernelPorts } from '@ferretry/kernel/contract';
import { byRecordedHarnessKey, recordedFamilyOfKey } from '@ferretry/core-ferrets/contract';
import type { CatalogMcpProvider, McpComponentRecord } from '@ferretry/plugin-catalogs/contract';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import { MCP_CONFIG, type McpItem } from '../../../contract/index.ts';
import { CatalogMcpProjectFile } from '../../adapters/catalog-project-file.ts';
import { mcpCatalogRuntime } from '../../lib/catalog-runtime.ts';
import type { McpInventoryService } from '../../lib/inventory/service.ts';
import type { McpInventoryFolder } from '../../lib/inventory/folders.ts';

/** The existing MCP kind provider, extracted without changing the install or sharing behavior. */
export function catalogItemsFeature({
  kernel,
  inventory,
  items,
  known,
  runtimes,
}: {
  readonly kernel: Pick<KernelPorts, 'config' | 'roots'>;
  readonly inventory: Pick<McpInventoryService, 'servers'>;
  readonly items: () => ReadonlyMap<string, McpItem>;
  readonly known: () => Promise<readonly McpInventoryFolder[]>;
  readonly runtimes: { current(): RuntimesApi | undefined };
}): CatalogMcpProvider {
  // ── what Catalogs asks of the MCP kind (`catalog.items:mcp`) ────────────────────────────────────────────────────
  // A catalog reads every declaration on the machine with what a conversion needs (v4's `inventory.servers()`), writes a
  // project's `.mcp.json` through the kernel's `project-files` root, and installs into a runtime through the item
  // file and the profile layer. The component of a component-scope server is the item as this machine stores it.
  const componentOf = (name: string): McpComponentRecord | undefined => {
    const item = items().get(name);
    return item === undefined
      ? undefined
      : { ...item, harness: item.harness === undefined ? undefined : recordedFamilyOfKey(item.harness) };
  };
  const catalogItems: CatalogMcpProvider = {
    kind: 'mcp',
    sources: async () =>
      (await inventory.servers()).map(server => {
        const name = server.declaration?.name ?? '';
        return {
          id: server.id,
          name,
          scope: server.scope,
          harness: byRecordedHarnessKey(server.harness, {
            claude: () => 'claude' as const,
            codex: () => 'codex' as const,
          }),
          source: server.source,
          declaration: server.declaration,
          component: server.scope === 'component' ? componentOf(name) : undefined,
        };
      }),
    projectRoots: async () => (await known()).map(folder => folder.root),
    project: new CatalogMcpProjectFile(
      async () => (await known()).map(folder => folder.root),
      root => kernel.roots.root('project-files', { subfolder: root, within: root }),
    ),
    runtime: mcpCatalogRuntime({
      runtimes: () => runtimes.current(),
      items,
      // The person's own install: the kernel decides from the ambient call (host, or a governed device holding
      // fleet.configure); a ferret's credential never reaches the install route.
      writeItem: async (name, patch, ifMatch) =>
        await kernel.config.writeAsCaller(MCP_CONFIG, name, { patch }, ifMatch === undefined ? undefined : { ifMatch }),
      removeItem: async name => await kernel.config.remove(MCP_CONFIG, name),
    }),
  };

  return catalogItems;
}
