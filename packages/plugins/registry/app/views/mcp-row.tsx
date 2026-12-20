/**
 * Registries' part of a ferret's MCP tab, into the two slots MCP offers (`@ferretry/plugin-mcp/contract`):
 * - `mcp.row` — "from Ines · v2" and a ⋯ with Publish / Uninstall on each server's row, the `controls` form of
 *   `RegistryItemRow`. Every row of one daemon shares ONE read of the installs and registries (`createRegistryRowsStore`).
 * - `mcp.install` — "More ▾ › Install from a file…" in the header, the offline way in to a registry file.
 */
import { daemonOfClient, daemonTitle, usePairedDaemons } from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { isMcpInstallSlotProps, isMcpRowSlotProps, type McpRowSlotProps } from '@ferretry/plugin-mcp/contract';
import { useMemo, useState } from 'react';
import { RegistryItemRow } from '../features/registries/registry-item-row.tsx';
import { RegistryMoreMenu } from '../features/registries/registry-more-menu.tsx';
import { useRegistryRowsStore } from '../features/registries/registry-row-tools.tsx';
import {
  type RegistryRowsStore,
  createRegistryRowsStore,
  readRegistryRows,
} from '../features/registries/registry-rows-store.ts';
import { InstallFromFileSheet } from '../features/registries/install-from-file-sheet.tsx';
import { type RegistryClient, registryClientOf } from '../lib/registry-client.ts';
import { RegistryClientProvider } from '../lib/client-context.tsx';
import { daemonConnection } from '../lib/machine.ts';

/** This daemon's connection, named by the paired list when this browser is paired with it. */
function useConnection(daemon: string) {
  const paired = usePairedDaemons().find(entry => entry.daemon === daemon);
  const daemonName = paired === undefined ? 'This machine' : daemonTitle(paired);
  return useMemo(() => daemonConnection({ daemonId: daemon, daemonName }), [daemon, daemonName]);
}

function McpRow({
  own,
  daemon,
  store,
  server,
}: {
  readonly own: RegistryClient;
  readonly daemon: string;
  readonly store: RegistryRowsStore;
  readonly server: McpRowSlotProps;
}) {
  const read = useRegistryRowsStore(store);
  const connection = useConnection(daemon);
  return (
    <RegistryClientProvider client={own}>
      <RegistryItemRow
        controls
        host={{ connection }}
        read={read}
        kind="mcp"
        itemName={server.name}
        label={server.name}
        source={{ kind: 'mcp', mcp: server.id }}
      />
    </RegistryClientProvider>
  );
}

/** One daemon's `mcp.row` panel: built once per client, and every row it draws shares the one store. */
export const createMcpRowPanel = (client: PluginClient): AppComponent<PanelProps> => {
  const own = registryClientOf(client);
  const store = createRegistryRowsStore(async () => await readRegistryRows(async () => own));
  return function McpRowPanel(props: PanelProps) {
    const daemon = daemonOfClient(client);
    return isMcpRowSlotProps(props) && daemon !== undefined ? (
      <McpRow own={own} daemon={daemon} store={store} server={props} />
    ) : null;
  };
};

function McpInstall({ own, daemon }: { readonly own: RegistryClient; readonly daemon: string }) {
  const [open, setOpen] = useState(false);
  const connection = useConnection(daemon);
  return (
    <RegistryClientProvider client={own}>
      <span data-registry-mcp-install="">
        <RegistryMoreMenu onInstallFromFile={() => setOpen(true)} />
      </span>
      {open ? <InstallFromFileSheet connection={connection} onClose={() => setOpen(false)} /> : null}
    </RegistryClientProvider>
  );
}

/** One daemon's `mcp.install` panel: the header's way in to a registry file. */
export const createMcpInstallPanel = (client: PluginClient): AppComponent<PanelProps> => {
  const own = registryClientOf(client);
  return function McpInstallPanel(props: PanelProps) {
    const daemon = daemonOfClient(client);
    return isMcpInstallSlotProps(props) && daemon !== undefined ? <McpInstall own={own} daemon={daemon} /> : null;
  };
};
