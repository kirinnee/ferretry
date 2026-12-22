/** What the Layout tab reads through: this plugin's rows over the half's own client, and the daemon's "it changed". */
import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { LayoutsChanged, LayoutsEndpoints } from '../../contract/index.ts';

export interface LayoutsConnection {
  readonly api: EndpointsClient<typeof LayoutsEndpoints>;
  /** Calls `listener` after every change anyone made to the layout or theme (`layouts.changed`). */
  onChanged(listener: () => void): () => void;
}

export const layoutsConnection = (client: PluginClient): LayoutsConnection => ({
  api: endpointsClient(LayoutsEndpoints, client),
  onChanged: listener => client.subscribe(LayoutsChanged, () => listener()),
});
