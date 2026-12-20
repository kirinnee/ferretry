/** The client a Registries view rides: the one the shell built this half with, handed down the tree. */

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { RegistryClientFactory } from '../features/registries/registries-api.ts';
import type { RegistryClient } from './registry-client.ts';

const ClientContext = createContext<RegistryClient | undefined>(undefined);

export function RegistryClientProvider({
  client,
  children,
}: {
  readonly client: RegistryClient;
  readonly children: ReactNode;
}) {
  return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>;
}

/** The daemon-bound client as today's factory: a client belongs to the machine the shell built this half for. */
export function useDaemonClient(): RegistryClientFactory {
  const client = useContext(ClientContext);
  return useMemo(
    () => async () => {
      if (client === undefined) throw new Error('A Registries view was drawn outside its client');
      return client;
    },
    [client],
  );
}
