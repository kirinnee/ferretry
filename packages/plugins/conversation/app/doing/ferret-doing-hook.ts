/**
 * `ferrets.doing`, PROVIDED (Ferrets' first page offers the name and the shape): the last step of one ferret, over this
 * plugin's own client on one daemon. The reader loads on the first ask, so this file holds no view code.
 */
import type { FerretsDoing } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';

export const doingFor = (client: Pick<PluginClient, 'call'>): FerretsDoing => ({
  doing: async ferret => (await import('./ferret-doing.ts')).readDoing(client, ferret),
});
