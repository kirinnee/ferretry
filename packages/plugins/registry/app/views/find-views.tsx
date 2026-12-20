/**
 * The Find screen: one search over every list, per daemon. The search, kind, list and "Downloaded" ride in the address
 * (`?q=&kind=&list=&downloaded=true`), read through the shell's router, so a refresh, Back and a shared link return to it.
 */

import { daemonOfClient, daemonTitle, usePairedDaemons, useRouter } from '@ferretry/app';
import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import { useCallback, useMemo } from 'react';
import { FindPage } from '../features/find/find-page.tsx';
import { type FindAddress, type FindAddressChange, findAddressOf, readFindAddress } from '../lib/find-address.ts';
import { RegistryClientProvider } from '../lib/client-context.tsx';
import { daemonConnection } from '../lib/machine.ts';
import { sharedMembers } from '../lib/members.ts';
import { type RegistryClient, registryClientOf } from '../lib/registry-client.ts';
import { daemonSharingPath } from '../lib/routes.ts';
import { useInstallHost } from './registries-views.tsx';

const THIS_DAEMON = 'this';

/** `location` is the address bar; a suite hands its own. */
interface FindLocation {
  readonly search: () => string;
  readonly pathname: () => string;
}

const BROWSER_LOCATION: FindLocation = {
  search: () => globalThis.location?.search ?? '',
  pathname: () => globalThis.location?.pathname ?? '/',
};

export function createFindScreen(client: PluginClient, where: FindLocation = BROWSER_LOCATION) {
  const own: RegistryClient = registryClientOf(client);
  return function FindScreen(_props: ScreenProps) {
    const id = daemonOfClient(client) ?? THIS_DAEMON;
    const paired = usePairedDaemons().find(daemon => daemon.daemon === id);
    const machineName = paired === undefined ? 'This machine' : daemonTitle(paired);
    const connection = useMemo(() => daemonConnection({ daemonId: id, daemonName: machineName }), [id, machineName]);
    const machines = useMemo(() => [{ connection, name: machineName }], [connection, machineName]);
    const installHost = useInstallHost(own, id, client);
    const { navigate } = useRouter();
    // The router re-renders this screen on every address change (a push, a replace, Back and Forward), so reading the
    // address here is always current.
    const search = where.search();
    const filter = useMemo(() => readFindAddress(search), [search]);
    const change = useCallback(
      (next: Parameters<FindAddress['change']>[0], how: FindAddressChange): void =>
        navigate(findAddressOf(where.pathname(), next), { replace: how === 'replace' }),
      [navigate],
    );
    const address = useMemo<FindAddress>(() => ({ filter, change }), [filter, change]);
    return (
      <RegistryClientProvider client={own}>
        <FindPage
          client={own}
          address={address}
          members={sharedMembers()}
          machines={machines}
          installHost={installHost}
          onAddRegistry={() => navigate(daemonSharingPath(connection.daemonId, 'shared'))}
        />
      </RegistryClientProvider>
    );
  };
}
