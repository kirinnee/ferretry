import { useViewPlace } from '@ferretry/app';
import { implementApp, type PluginClient } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { MachinesTab } from './machines-tab.tsx';

/**
 * Remotes (app half): Settings › Machines. It is this plugin's own settings tab (declared in the manifest), so Access's Devices
 * screens are not touched; the list joins what Access knows (who is registered) with what this plugin knows (who is linked).
 */
export const machinesTab = (client: PluginClient) =>
  function MachinesSettingsTab() {
    const daemon = useViewPlace()?.daemon;
    return createElement(MachinesTab, { ...(daemon === undefined ? {} : { daemon }), client });
  };

export default implementApp(manifest, { build: ({ client }) => ({ settings: { machines: machinesTab(client) } }) });
