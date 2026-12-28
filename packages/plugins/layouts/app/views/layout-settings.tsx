/** The `layout` Settings tab: the layout in use, its changes for every device, and this device's own. */

import {
  daemonOfClient,
  MachineOfflineLine,
  useAbsentPanels,
  useDeviceLayout,
  useMachineBack,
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
  away,
  backSignal,
}: {
  readonly connection: LayoutsConnection;
  readonly device: DeviceLayout;
  readonly away: boolean;
  readonly backSignal: number;
}) {
  return (
    <LayoutSettings
      connection={connection}
      device={device}
      away={away}
      backSignal={backSignal}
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
    const { away, back } = useMachineBack(daemon);
    // No device layout means no shell (a harness): there is no installed set to list, and the hook would refuse.
    return (
      <>
        <MachineOfflineLine daemon={daemon} away={away} />
        {device === undefined ? (
          <LayoutSettings connection={connection} away={away} backSignal={back} />
        ) : (
          <InShell connection={connection} device={device} away={away} backSignal={back} />
        )}
      </>
    );
  };
}
