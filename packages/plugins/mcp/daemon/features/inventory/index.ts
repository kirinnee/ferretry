import { randomBytes } from 'node:crypto';
import type { FerretId } from '@ferretry/kernel/contract';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { type McpInventoryDeps, McpInventoryService } from '../../lib/inventory/service.ts';

/** One private key per daemon process; never persisted, logged or included in a response. */
const definitionKey = randomBytes(32);

type InventoryFeatureDeps = Omit<McpInventoryDeps, 'definitionKey' | 'ferrets'> & {
  readonly ferrets: Pick<FerretsApi, 'get' | 'harnessFacts'>;
};

/** Inventory composition: inject the private process key and the ferret view the inventory reads. */
export function inventoryFeature(deps: InventoryFeatureDeps): McpInventoryService {
  const { ferrets, ...inventory } = deps;
  return new McpInventoryService({
    ...inventory,
    definitionKey,
    ferrets: {
      get: async id => {
        const ferret = await ferrets.get(id as FerretId);
        // Any harness declaring an MCP document is listed; add/approve still serve the harnesses whose files they write.
        return ferret?.folder === undefined || ferrets.harnessFacts(ferret.harness) === undefined
          ? undefined
          : {
              id: ferret.id,
              harness: ferret.harness,
              runner: ferret.runner,
              folder: ferret.folder,
              ...(ferret.runtime === undefined ? {} : { runtime: ferret.runtime }),
            };
      },
    },
  });
}
