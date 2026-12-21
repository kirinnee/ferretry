/**
 * Info › Folder › MCP, and the Tools row: every MCP server this ferret sees, from every scope — Project, Local, User and
 * Ferretry — each with where it stands, Check and Sign in (docs/mcp-scopes.md).
 *
 * The rows are the shared `McpServerRow`, the same one Settings › MCP servers draws, and every act goes through
 * `useMcpServerActions`: Check asks the daemon to connect AS THIS FERRET would, and Sign in is the server's flow under its
 * own subject — which is what lets a project's `.mcp.json` server sign in at all. The panel reads one ferret's servers
 * through the half's own client; no secret value, token or program argument ever reaches it.
 * It offers two slots (contract/slots.ts): `mcp.row` after each row's Check and Sign in, and `mcp.install` beside "Add…"
 * — where Catalogs draws "from Ines · v2", Share / Uninstall, and "Install from a file…".
 */
import { daemonOfClient, PanelSlot } from '@ferretry/app';
import {
  ContextFailure,
  ContextFilterBar,
  contextEmptyCopy,
  ContextNote,
  Loading,
  type ReadPress,
  useContextRead,
} from '@ferretry/app/ui';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  MCP_INSTALL_SLOT,
  MCP_ROW_SLOT,
  type McpInstallSlotProps,
  type McpRowSlotProps,
} from '../../contract/index.ts';
import { type McpClient, readFerretMcpServers } from '../lib/client.ts';
import {
  type McpChip,
  MCP_EMPTY,
  MCP_SCOPE_LABEL,
  MCP_SCOPE_TITLE,
  MCP_SEARCH_LABEL,
  MCP_TRANSPORT_LABEL,
  mcpChips,
  sortedMcpServers,
  visibleMcpServers,
} from '../lib/mcp-model.ts';
import './mcp.css';
import { AddMcpDialog } from './add-mcp-dialog.tsx';
import { useRuntimeNames } from '../lib/runtime-names.ts';
import { RepoFilesBanner } from './repo-files-banner.tsx';
import { McpServerDetails } from './server-details.tsx';
import { McpScreensPanel } from '../mcp-apps/review.tsx';
import { McpServerRow, useMcpServerActions } from './server-row.tsx';

/** The machine's own name, for a failure said in words: a half talks to ONE daemon and does not know its label. */
export const MACHINE_NAME = 'This machine';

export interface McpServersPanelProps {
  readonly client: McpClient;
  /** The ferret whose servers these are: Check reaches each one as it does. */
  readonly ferretId: string;
  /** Whether this connection may control the ferret: "Add…" is offered only then (the daemon refuses the write anyway). */
  readonly canControl?: boolean;
  readonly now?: () => number;
  readonly searchDebounceMs?: number;
  /** A chat's Review link opens exactly its harness-visible server, including repository prefixes. */
  readonly focusServer?: string;
}

export function McpServersPanel({
  client,
  ferretId,
  canControl = true,
  now = Date.now,
  searchDebounceMs,
  focusServer,
}: McpServersPanelProps) {
  const loader = useCallback(
    async (_signal: AbortSignal, press: ReadPress) => await readFerretMcpServers(client, ferretId, press),
    [client, ferretId],
  );
  const read = useContextRead(loader, true);
  const { load, reload, refresh } = read;
  const actions = useMcpServerActions({ client, machineName: MACHINE_NAME, ferretId, now }, refresh);
  const daemon = daemonOfClient(client);
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<McpChip>('all');
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (focusServer === undefined || load.kind !== 'ready') return;
    const server = load.value.servers.find(server => server.name === focusServer);
    if (server !== undefined)
      setShown(previous => (previous.has(server.id) ? previous : new Set([...previous, server.id])));
  }, [load, focusServer]);
  // "Seen by" names runtimes in words: read their names once a details block is first opened.
  const runtimeNames = useRuntimeNames(client, shown.size > 0);
  const toggleDetails = (id: string): void =>
    setShown(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const repoFilesBanner = (
    <RepoFilesBanner
      client={client}
      ferretId={ferretId}
      canControl={canControl}
      machineName={MACHINE_NAME}
      onApproved={refresh}
    />
  );

  if (load.kind === 'failed')
    return (
      <div className="flex min-w-0 flex-col gap-sm" data-mcp-panel="">
        {repoFilesBanner}
        <ContextFailure
          machineName={MACHINE_NAME}
          what="read this ferret’s MCP servers"
          reason={load.reason}
          onRetry={reload}
        />
      </div>
    );
  if (load.kind !== 'ready')
    return (
      <div className="flex min-w-0 flex-col gap-sm" data-mcp-panel="">
        {repoFilesBanner}
        <Loading kind="page" label="Reading MCP servers…" />
      </div>
    );

  const nowMs = now();
  const inventory = load.value;
  const servers = sortedMcpServers(inventory.servers);
  const chips = mcpChips(servers, query, actions.checks, nowMs);
  const visible = visibleMcpServers(servers, query, chip, actions.checks, nowMs).filter(
    server => focusServer === undefined || server.name === focusServer,
  );
  const total = visibleMcpServers(servers, '', chip, actions.checks, nowMs).length;
  const chipLabel = chip === 'all' ? 'All' : 'Needs attention';

  return (
    <div className="flex min-w-0 flex-col gap-sm" data-mcp-panel="">
      {repoFilesBanner}
      <ContextFilterBar
        searchLabel={MCP_SEARCH_LABEL}
        query={query}
        onQueryChange={setQuery}
        chips={chips}
        chip={chip}
        onChipChange={setChip}
        {...(searchDebounceMs === undefined ? {} : { debounceMs: searchDebounceMs })}
      />
      <div className="flex min-w-0 items-center justify-between gap-sm text-meta text-muted">
        <span>
          {servers.length} server{servers.length === 1 ? '' : 's'} this ferret sees
        </span>
        <span className="flex flex-wrap items-center gap-sm">
          {daemon !== undefined && canControl ? (
            <PanelSlot
              daemon={daemon}
              slot={MCP_INSTALL_SLOT}
              subject={ferretId}
              props={{ ferret: ferretId } satisfies McpInstallSlotProps}
            />
          ) : null}
          {canControl ? (
            <button
              className="fy-mcp-link inline-flex items-center gap-1 text-meta"
              data-mcp-add=""
              onClick={() => setAdding(true)}
              type="button"
            >
              <Plus aria-hidden="true" size={13} />
              Add…
            </button>
          ) : null}
        </span>
      </div>
      {inventory.problems.map(problem => (
        <p key={problem.source} className="m-0 break-words text-meta text-warn" data-context-mcp-problem="">
          {problem.message}
        </p>
      ))}
      {visible.length === 0 ? (
        <ContextNote>{contextEmptyCopy(MCP_EMPTY, total, query, chipLabel)}</ContextNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0" data-context-list="mcp">
          {visible.map(server => (
            <li key={server.id} className="border-b border-border-soft" data-context-mcp={server.name}>
              <McpServerRow
                server={server}
                actions={actions}
                nowMs={nowMs}
                rowSlot={
                  daemon === undefined ? undefined : (
                    <PanelSlot
                      daemon={daemon}
                      slot={MCP_ROW_SLOT}
                      subject={ferretId}
                      props={
                        {
                          ferret: ferretId,
                          id: server.id,
                          name: server.name,
                          scope: server.scope,
                        } satisfies McpRowSlotProps
                      }
                    />
                  )
                }
              />
              <button
                aria-expanded={shown.has(server.id)}
                className="fy-mcp-link text-meta"
                data-mcp-details-toggle={server.name}
                onClick={() => toggleDetails(server.id)}
                title={`${MCP_SCOPE_LABEL[server.scope]}: ${MCP_SCOPE_TITLE[server.scope]}`}
                type="button"
              >
                {shown.has(server.id) ? 'Hide details' : `Show details · ${MCP_TRANSPORT_LABEL[server.transport]}`}
              </button>
              {shown.has(server.id) ? <McpServerDetails server={server} names={runtimeNames} /> : null}
              {shown.has(server.id) && server.scope !== 'ferretry' ? (
                <McpScreensPanel client={client} id={server.id} ferretId={ferretId} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {actions.sheet}
      {adding && canControl ? (
        <AddMcpDialog
          client={client}
          ferretId={ferretId}
          onClose={() => {
            setAdding(false);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
