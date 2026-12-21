import { PanelSlot, PluginsSettings, useViewPlace } from '@ferretry/app';
import type { AppComponent, SettingsProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';

/**
 * Plugin Host's app half: Settings › Plugins (`PluginsSettings`, docs/plugin-loading.md § Settings). The page reads the
 * app's own loader for this machine — the signed list, what each entry resolved to and where its client half runs from —
 * and the daemon's `GET /v1/plugins/added` for the agenda ask a waiting plugin is answered on. It approves nothing: the yes is
 * given on the ask. The daemon serves the signed list (`GET /v1/plugins/list`) and every client half the app loads.
 */
export default implementApp(manifest, {
  build: ({ client }) => {
    const PluginsTab: AppComponent<SettingsProps> = () => {
      const place = useViewPlace();
      return place === null
        ? null
        : createElement(PluginsSettings, {
            daemon: place.daemon,
            client,
            rowSlot: id =>
              createElement(PanelSlot, { daemon: place.daemon, slot: 'plugin-host.row', props: { pluginId: id } }),
          });
    };
    return { settings: { plugins: PluginsTab } };
  },
});
