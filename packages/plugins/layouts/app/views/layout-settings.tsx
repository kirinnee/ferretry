/** The `layout` Settings tab: the layout in use, its changes for every device, and this device's own. */

import {
  daemonOfClient,
  MachineOfflineLine,
  useAbsentPanels,
  useDeviceLayout,
  useMachineOnline,
  useNavCatalog,
} from '@ferretry/app';
import type { DeviceLayout } from '@ferretry/app';
import type { PluginClient, SettingsProps } from '@ferretry/kernel/manifest';
import { LayoutSettings } from '../features/layout/layout-settings.tsx';
import { type LayoutsConnection, layoutsConnection } from '../lib/layouts-connection.ts';

/** Inside the shell: the installed navigation set is the fixed list the tab reorders and hides from. */
function InShell({
  connection,
  device,
  online,
}: {
  readonly connection: LayoutsConnection;
  readonly device: DeviceLayout;
  readonly online: boolean;
}) {
  return (
    <LayoutSettings
      connection={connection}
      device={device}
      online={online}
      navCatalog={useNavCatalog()}
      absentPanels={useAbsentPanels('ferret.side')}
    />
  );
}

export function createLayoutSettings(client: PluginClient) {
  const connection = layoutsConnection(client);
  const daemon = daemonOfClient(client) ?? '';
  return function LayoutSettingsTab(_props: SettingsProps) {
    const device = useDeviceLayout();
    const online = useMachineOnline(daemon);
    // No device layout means no shell (a harness): there is no installed set to list, and the hook would refuse.
    return (
      <>
        <MachineOfflineLine daemon={daemon} />
        {device === undefined ? (
          <LayoutSettings connection={connection} online={online} />
        ) : (
          <InShell connection={connection} device={device} online={online} />
        )}
      </>
    );
  };
}
