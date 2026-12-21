import { McpScreensPanel } from '../mcp-apps/review.tsx';
/**
 * Settings › MCP servers: every MCP server on this machine, once each, with every runtime that sees it, where it stands,
 * Check and Sign in; and, for a server a Ferretry component configures, its sign-in section (who it is with, the secrets
 * it lives under, Sign out). Signing in is the daemon's OAuth client at work (docs/mcp-oauth.md): the app only opens the
 * provider's page and hands the daemon back the address the provider sent the browser to, and no token ever reaches it.
 */
import {
  ContextFailure,
  ContextFilterBar,
  contextEmptyCopy,
  ContextNote,
  Loading,
  useChangeAuthority,
  type ReadPress,
  useContextRead,
} from '@ferretry/app/ui';
import { Plus } from 'lucide-react';
import { useCallback, useState } from 'react';
import { type McpClient, readMachineMcpServers, readStoredMcpServers, setStoredMcpServer } from '../lib/client.ts';
import { isOn, turnedOffSentence } from '../lib/stored-model.ts';
import { useRuntimeNames } from '../lib/runtime-names.ts';
import { useMcpSignIns } from '../lib/use-sign-ins.ts';
import { AddMcpDialog } from './add-mcp-dialog.tsx';
import { type McpChip, MCP_SEARCH_LABEL, mcpChips, sortedMcpServers, visibleMcpServers } from '../lib/mcp-model.ts';
import './mcp.css';
import { MACHINE_NAME } from './servers-panel.tsx';
import { McpSignInSection } from './sign-in-section.tsx';
import { McpStoredSection, type StoredRead } from './stored-section.tsx';
import { McpTrustSection } from './trust-section.tsx';
import { McpServerDetails } from './server-details.tsx';
import { McpAlwaysLoaded } from './always-loaded.tsx';
import { McpServerRow, useMcpServerActions } from './server-row.tsx';

export interface McpSettingsProps {
  readonly client: McpClient;
  readonly now?: () => number;
  readonly origin?: string;
  /** The stored server a link named (`?stored=`). */
  readonly linkedStored?: string;
}

export function McpSettings({ client, now = Date.now, origin, linkedStored }: McpSettingsProps) {
  const loader = useCallback(
    async (_signal: AbortSignal, press: ReadPress) => await readMachineMcpServers(client, press),
    [client],
  );
  const { load, reload, refresh } = useContextRead(loader, true);
  const runtimeNames = useRuntimeNames(client);
  const actions = useMcpServerActions(
    { client, machineName: MACHINE_NAME, now, ...(origin === undefined ? {} : { origin }) },
    refresh,
  );
  // One read of each answer every server's sign-in section needs, however many servers sign in.
  const signIns = useMcpSignIns(client);
  const authority = useChangeAuthority(client);
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<McpChip>('all');
  const [adding, setAdding] = useState(false);
  const storedLoader = useCallback(
    async (_signal: AbortSignal, press: ReadPress) => await readStoredMcpServers(client, press),
    [client],
  );
  const stored = useContextRead(storedLoader, true);
  const [storedNote, setStoredNote] = useState('');
  const storedRead: StoredRead =
    stored.load.kind === 'ready'
      ? { kind: 'ready', value: stored.load.value }
      : stored.load.kind === 'failed'
        ? { kind: 'failed', reason: stored.load.reason }
        : { kind: 'loading' };
  const storedChanged = (): void => {
    stored.refresh();
    refresh();
  };
  const turnOff = async (name: string, etag: string): Promise<void> => {
    try {
      setStoredNote(turnedOffSentence(await setStoredMcpServer(client, name, { etag, off: true })));
    } catch (cause) {
      setStoredNote(cause instanceof Error ? cause.message : 'This machine did not answer.');
    }
    storedChanged();
  };

  if (load.kind === 'failed')
    return (
      <ContextFailure machineName={MACHINE_NAME} what="read the MCP servers" reason={load.reason} onRetry={reload} />
    );
  if (load.kind !== 'ready') return <Loading kind="page" label="Reading MCP servers…" />;

  const nowMs = now();
  const canChange = authority?.kind !== 'refused';
  // The servers that are on and stored here: their rows below offer "Always loaded" and "Turn off".
  const onHere = new Map(
    storedRead.kind === 'ready'
      ? storedRead.value.servers.filter(isOn).map(server => [server.name, server] as const)
      : [],
  );
  const setPinned = async (name: string, etag: string, pinned: boolean) => {
    try {
      return await setStoredMcpServer(client, name, { etag, pinned });
    } finally {
      storedChanged();
    }
  };
  const servers = sortedMcpServers(load.value.servers);
  const chips = mcpChips(servers, query, actions.checks, nowMs);
  const visible = visibleMcpServers(servers, query, chip, actions.checks, nowMs);
  // Every server the machine has, whatever chip is on: a chip that shows none is not a machine that has none.
  const total = servers.length;
  const chipLabel = chip === 'all' ? 'All' : 'Needs attention';
  const emptyCopy =
    total > 0 && chip === 'attention' && query.trim() === ''
      ? 'No servers need attention.'
      : contextEmptyCopy('No runtime on this machine sees an MCP server.', total, query, chipLabel);

  return (
    <section aria-label="MCP servers" className="flex min-w-0 flex-col gap-sm" data-settings="mcp">
      <p className="m-0 text-cell leading-base text-muted">
        An MCP server gives a ferret more tools. These are the servers any runtime on this machine sees; Check connects
        to one the way a ferret would and lists its tools.
      </p>
      <McpStoredSection
        client={client}
        read={storedRead}
        canChange={canChange}
        {...(linkedStored === undefined ? {} : { linked: linkedStored })}
        note={storedNote}
        onNote={setStoredNote}
        onChanged={storedChanged}
        onRetry={stored.reload}
      />
      {authority?.kind === 'refused' ? null : (
        <div>
          <button
            className="fy-mcp-link inline-flex items-center gap-1 text-meta"
            data-mcp-add=""
            onClick={() => setAdding(true)}
            type="button"
          >
            <Plus aria-hidden="true" size={13} />
            Add…
          </button>
        </div>
      )}
      <div className="min-w-0 max-w-[28rem]">
        <ContextFilterBar
          searchLabel={MCP_SEARCH_LABEL}
          query={query}
          onQueryChange={setQuery}
          chips={chips}
          chip={chip}
          onChipChange={setChip}
        />
      </div>
      {load.value.problems.map(problem => (
        <p key={problem.source} className="m-0 break-words text-meta text-warn" data-context-mcp-problem="">
          {problem.message}
        </p>
      ))}
      {visible.length === 0 ? (
        <ContextNote>{emptyCopy}</ContextNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0" data-context-list="mcp">
          {visible.map(server => {
            const section = server.scope === 'component' && server.signIn !== undefined;
            const here = server.scope === 'component' ? onHere.get(server.name) : undefined;
            return (
              <li key={server.id} className="border-b border-border-soft" data-context-mcp={server.name}>
                {/* A server with its own sign-in section leaves Sign in to that section. */}
                <McpServerRow server={server} actions={actions} nowMs={nowMs} offerSignIn={!section} />
                <McpServerDetails server={server} names={runtimeNames} />
                {here === undefined ? null : (
                  <McpAlwaysLoaded
                    key={here.etag}
                    name={server.name}
                    harness={server.harness}
                    pinned={here.pinned}
                    canChange={canChange}
                    onSet={pinned => setPinned(server.name, here.etag, pinned)}
                  />
                )}
                {canChange && here !== undefined ? (
                  <button
                    className="fy-mcp-link fy-mcp-stored-off text-meta"
                    data-mcp-turn-off={server.name}
                    onClick={() => void turnOff(server.name, here.etag)}
                    type="button"
                  >
                    Turn off
                  </button>
                ) : null}
                {server.scope === 'ferretry' ? null : <McpScreensPanel client={client} id={server.id} />}
                {section && server.signIn !== undefined ? (
                  <McpSignInSection
                    client={client}
                    signIns={signIns}
                    authority={authority}
                    component={server.signIn.subject}
                    machineName={MACHINE_NAME}
                    online
                    now={now}
                    {...(origin === undefined ? {} : { origin })}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {actions.sheet}
      <McpTrustSection client={client} canChange={authority?.kind !== 'refused'} />
      {adding ? (
        <AddMcpDialog
          client={client}
          onClose={() => {
            setAdding(false);
            refresh();
          }}
        />
      ) : null}
    </section>
  );
}
