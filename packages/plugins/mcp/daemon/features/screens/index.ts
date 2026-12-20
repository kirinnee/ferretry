import type { KernelPorts } from '@ferretry/kernel/contract';
import type { McpCheckService } from '../../lib/inventory/check.ts';
import type { McpInventoryService } from '../../lib/inventory/service.ts';
import type { McpCatalog, McpCatalogStore } from '../../lib/catalog/service.ts';
import { McpScreens } from './service.ts';
import { screenHtmlRefusal } from './html-policy.ts';
import { screenRoutes } from './routes.ts';

export function screensFeature({
  kernel,
  inventory,
  check,
  catalog,
  store,
}: {
  readonly kernel: Pick<KernelPorts, 'clock'>;
  readonly inventory: Pick<McpInventoryService, 'ferret'>;
  readonly check: Pick<McpCheckService, 'screenServer' | 'readScreens'>;
  readonly catalog: Pick<McpCatalog, 'update'>;
  readonly store: Pick<McpCatalogStore, 'read'>;
}) {
  const service = new McpScreens({
    now: () => kernel.clock.nowMs(),
    state: { read: () => store.read(), update: change => catalog.update(change) },
    refusal: screenHtmlRefusal,
    reader: {
      resolve: (id, ferret) => check.screenServer(id, ferret),
      read: (id, ferret) => check.readScreens(id, ferret),
      forUse: async use => {
        const matching = (await inventory.ferret(use.ferretId)).servers.filter(server => server.name === use.server);
        const match = matching[0];
        if (matching.length !== 1 || match === undefined || use.serverDigest === undefined) return undefined;
        const server = await check.screenServer(match.id, use.ferretId);
        return server.appDigest === use.serverDigest ? server : undefined;
      },
    },
  });
  return { service, routes: screenRoutes(service) };
}
