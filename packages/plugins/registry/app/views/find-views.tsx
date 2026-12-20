/** The Find screen: one search over every list, per daemon. */

import { daemonOfClient, daemonTitle, usePairedDaemons, useRouter } from '@ferretry/app';
import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { FindPage } from '../features/find/find-page.tsx';
import { RegistryClientProvider } from '../lib/client-context.tsx';
import { daemonConnection } from '../lib/machine.ts';
import { sharedMembers } from '../lib/members.ts';
import { type RegistryClient, registryClientOf } from '../lib/registry-client.ts';
import { daemonSharingPath } from '../lib/routes.ts';
import { useInstallHost } from './registries-views.tsx';

const THIS_DAEMON = 'this';

export function createFindScreen(client: PluginClient) {
  const own: RegistryClient = registryClientOf(client);
  return function FindScreen(_props: ScreenProps) {
    const id = daemonOfClient(client) ?? THIS_DAEMON;
    const paired = usePairedDaemons().find(daemon => daemon.daemon === id);
    const machineName = paired === undefined ? 'This machine' : daemonTitle(paired);
    const connection = useMemo(() => daemonConnection({ daemonId: id, daemonName: machineName }), [id, machineName]);
    const machines = useMemo(() => [{ connection, name: machineName }], [connection, machineName]);
    const installHost = useInstallHost(own, id, client);
    const { navigate } = useRouter();
    return (
      <RegistryClientProvider client={own}>
        <FindPage
          client={own}
          members={sharedMembers()}
          machines={machines}
          installHost={installHost}
          onAddRegistry={() => navigate(daemonSharingPath(connection.daemonId, 'shared'))}
        />
      </RegistryClientProvider>
    );
  };
}
