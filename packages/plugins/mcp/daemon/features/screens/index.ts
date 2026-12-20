import type { KernelPorts } from '@ferretry/kernel/contract';
import type { McpCheckService } from '../../lib/inventory/check.ts';
import type { McpCatalog, McpCatalogStore } from '../../lib/catalog/service.ts';
import { McpScreens } from './service.ts';
import { screenHtmlRefusal } from './html-policy.ts';
import { screenRoutes } from './routes.ts';
import { McpScreensChanged } from '../../../contract/screens.ts';

export function screensFeature({
  kernel,
  check,
  catalog,
  store,
}: {
  readonly kernel: Pick<KernelPorts, 'clock' | 'events'>;
  readonly check: Pick<McpCheckService, 'screenServer' | 'readScreens'>;
  readonly catalog: Pick<McpCatalog, 'update'>;
  readonly store: Pick<McpCatalogStore, 'read'>;
}) {
  const service = new McpScreens({
    now: () => kernel.clock.nowMs(),
    state: { read: () => store.read(), update: change => catalog.update(change) },
    refusal: screenHtmlRefusal,
    reader: {
      resolve: (id, ferret) => check.screenServer(id, ferret, false),
      read: (id, ferret) => check.readScreens(id, ferret),
      forUse: async use => {
        const digest = (await store.read()).screenBindings[use.ferretId]?.[use.server];
        return digest === undefined ? undefined : { id: use.server, name: use.server, source: 'Launch', digest };
      },
    },
  });
  return { service, routes: screenRoutes(service, () => kernel.events.publish(McpScreensChanged, {})) };
}
