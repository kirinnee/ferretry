import type { KernelPorts } from '@ferretry/kernel/contract';
import type { McpCheckService } from '../../lib/inventory/check.ts';
import type { McpCatalog, McpCatalogStore } from '../../lib/catalog/service.ts';
import { McpScreens } from './service.ts';
import { screenHtmlRefusal } from './html-policy.ts';
import { screenRoutes } from './routes.ts';
import { McpScreensChanged } from '../../../contract/screens.ts';
import type { ScreenLaunchBindings } from './launch.ts';

export function screensFeature({
  kernel,
  check,
  catalog,
  store,
  bindings,
}: {
  readonly kernel: Pick<KernelPorts, 'clock' | 'events'>;
  readonly check: Pick<McpCheckService, 'screenServer' | 'readScreens'>;
  readonly catalog: Pick<McpCatalog, 'update'>;
  readonly store: Pick<McpCatalogStore, 'read'>;
  readonly bindings: ScreenLaunchBindings;
}) {
  const service = new McpScreens({
    now: () => kernel.clock.nowMs(),
    state: {
      read: () => store.read(),
      update: async change => {
        await bindings.retry();
        return catalog.update(change);
      },
    },
    refusal: screenHtmlRefusal,
    changed: serverId => kernel.events.publish(McpScreensChanged, { serverId }),
    reader: {
      resolve: (id, ferret) => check.screenServer(id, ferret, false),
      read: (id, ferret) => check.readScreens(id, ferret),
      forUse: async use => {
        const binding = await bindings.identity(use.ferretId, use.server);
        return binding === undefined
          ? undefined
          : {
              id: use.server,
              name: use.server,
              source: 'Launch',
              serverId: binding.serverId,
              digest: binding.definition,
            };
      },
    },
  });
  return { service, routes: screenRoutes(service) };
}
