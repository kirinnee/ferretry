import { daemonOfClient, daemonTitle, usePairedDaemons } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import { RegistryClientProvider } from '../lib/client-context.tsx';
import { daemonConnection } from '../lib/machine.ts';
import { registryClientOf, type RegistryClient } from '../lib/registry-client.ts';
import { AddToRegistrySheet } from '../features/registries/add-to-registry-sheet.tsx';

/** One way into Registry's existing complete-file review, offered only on added plugin rows. */
export function PluginPublishRow({
  own,
  daemon,
  id,
}: {
  readonly own: RegistryClient;
  readonly daemon: string;
  readonly id: string;
}) {
  const [open, setOpen] = useState(false);
  const paired = usePairedDaemons().find(entry => entry.daemon === daemon);
  const connection = daemonConnection({
    daemonId: daemon,
    daemonName: paired === undefined ? 'This machine' : daemonTitle(paired),
  });
  return (
    <RegistryClientProvider client={own}>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} aria-label={`Add ${id} to a registry`}>
        Add to registry
      </Button>
      {open ? (
        <AddToRegistrySheet
          connection={connection}
          source={{ kind: 'plugin', plugin: id }}
          label={id}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </RegistryClientProvider>
  );
}

export const createPluginRowPanel = (client: PluginClient): AppComponent<PanelProps> => {
  const own = registryClientOf(client);
  return function PluginRowPanel(props: PanelProps) {
    const daemon = daemonOfClient(client);
    const id = 'pluginId' in props ? props.pluginId : undefined;
    return daemon !== undefined && typeof id === 'string' && /^[a-z][a-z0-9-]{0,39}$/u.test(id) ? (
      <PluginPublishRow own={own} daemon={daemon} id={id} />
    ) : null;
  };
};
