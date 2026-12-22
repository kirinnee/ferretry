import type { DaemonContext } from '@ferretry/kernel/manifest';
import { McpLaunchNames } from '../../../contract/index.ts';
import type manifest from '../../../manifest.ts';
import type { McpCatalog } from '../../lib/catalog/service.ts';
import { withLaunchOmissions } from '../../lib/catalog/launch-omissions.ts';
import type { ScreenLaunchBindings } from '../screens/launch.ts';

/** What the harness plugins say about their own launches (`mcp.launch-names`): the names they own, and the ones they left out. */
export function launchNames(
  hooks: Pick<DaemonContext<typeof manifest>['hooks'], 'contributions'>,
  screens: Pick<ScreenLaunchBindings, 'identity'>,
) {
  // Read on each call: a harness plugin may contribute after this half is built.
  const sources = () => hooks.contributions(McpLaunchNames).map(({ item }) => item);
  return {
    /** Every name a harness's own settings own, which no wrapper alias may take. */
    reserved: async (harness: string, runtime: string | undefined): Promise<ReadonlySet<string>> =>
      new Set(
        (await Promise.all(sources().map(item => item.reservedNames(harness, runtime)))).flatMap(names => [...names]),
      ),
    /** The catalog as the inventory reads it: the servers a ferret's launch left out are marked so. */
    inventoryOver: (catalog: Pick<McpCatalog, 'servers'>): Pick<McpCatalog, 'servers'> => ({
      servers: async (ferret, harness) => {
        const result = await catalog.servers(ferret, harness);
        const reports = await Promise.all(
          sources().map(item =>
            item.omittedNames === undefined ? new Set<string>() : item.omittedNames(ferret.harness, ferret.id),
          ),
        );
        const names = reports.some(report => report === undefined)
          ? undefined
          : new Set(reports.flatMap(report => [...(report ?? [])]));
        return {
          ...result,
          servers: await withLaunchOmissions(result.servers, names, name => screens.identity(ferret.id, name)),
        };
      },
    }),
  };
}
