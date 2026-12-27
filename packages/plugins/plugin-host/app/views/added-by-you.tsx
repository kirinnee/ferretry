import {
  Button,
  Markdown,
  type PluginFacts,
  type PluginFactsView,
  SettingGroup,
  SettingRow,
  useReferenceSurface,
  usePluginFacts,
  useViewPlace,
} from '@ferretry/app';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { PluginLogsSchema } from '../../contract/wire.ts';

/**
 * SETTINGS › GENERAL › PLUGINS, the group "Added by you": every plugin somebody added to this machine, by name, its state in
 * words, and the three things a person does with one: APPROVE (opens the review that already exists, the agenda ask — there is
 * no second way to say yes), LOGS and REMOVE (which asks first and says what is deleted). The kernel's page offers this group
 * through the slot `plugins.more`; this plugin fills it, so with Plugin Host off nothing stands there and the switches still work.
 * An added plugin has no switch: the machine switches only built-in ones.
 */

/** `GET /v1/plugins/added`: only what this page reads — which plugin waits, and the agenda ask it waits on. */
const AddedListSchema = z.object({
  plugins: z.array(z.object({ id: z.string(), pending: z.object({ ask: z.string().max(40).optional() }).optional() })),
});

/** What Remove deletes, in the words of the verb that does it (`fy plugin rm`): said in the question, never softer than the act. */
export const REMOVE_WORDS = 'It stops, its approval is forgotten and its folder is deleted. This cannot be undone.';

/** The state in words, only when it is not the ordinary one (running says nothing). */
function stateWords(facts: PluginFacts): string | undefined {
  switch (facts.state) {
    case 'running':
      return facts.screenProblem === undefined ? undefined : `Screen not shown: ${facts.screenProblem}`;
    case 'pending-approval':
      return 'Waiting for your yes';
    case 'parked':
      return facts.reason === undefined ? 'Parked' : `Parked: ${facts.reason}`;
    case 'stopped':
      return facts.reason === undefined ? 'Stopped' : `Stopped: ${facts.reason}`;
  }
}

/** The agenda ask each waiting plugin is answered on, read from the daemon's own list of added plugins; none when it cannot be read. */
function useAsks(client: PluginClient, signedAt: string | undefined): ReadonlyMap<string, string> {
  const [asks, setAsks] = useState<ReadonlyMap<string, string>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when a new list arrives (`signedAt`), not on every render.
  useEffect(() => {
    let current = true;
    client
      .call('GET /v1/plugins/added', { quiet: true })
      .then(body => {
        const parsed = AddedListSchema.safeParse(body);
        if (!current || !parsed.success) return;
        setAsks(
          new Map(
            parsed.data.plugins.flatMap(plugin =>
              plugin.pending?.ask === undefined ? [] : [[plugin.id, plugin.pending.ask] as const],
            ),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [client, signedAt]);
  return asks;
}

function AddedRow({
  facts,
  ask,
  client,
  rowSlot,
}: {
  readonly facts: PluginFacts;
  readonly ask: string | undefined;
  readonly client: PluginClient;
  readonly rowSlot: ReactNode;
}) {
  const references = useReferenceSurface();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<'asking' | 'busy' | undefined>(undefined);
  const [removed, setRemoved] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [logs, setLogs] = useState<readonly string[] | 'busy' | undefined>(undefined);
  const words = stateWords(facts);

  const showLogs = useCallback(async (): Promise<void> => {
    setLogs('busy');
    setProblem(undefined);
    try {
      const parsed = PluginLogsSchema.parse(
        await client.call('GET /v1/plugins/added/:id/logs', { params: { id: facts.id } }),
      );
      setLogs(parsed.lines);
    } catch (cause) {
      setLogs(undefined);
      setProblem(cause instanceof Error ? cause.message : 'The logs could not be read.');
    }
  }, [client, facts.id]);

  const remove = useCallback(async (): Promise<void> => {
    setRemoving('busy');
    setProblem(undefined);
    try {
      await client.call('DELETE /v1/plugins/added/:id', { params: { id: facts.id } });
      setRemoved(true);
    } catch (cause) {
      setRemoving(undefined);
      setProblem(cause instanceof Error ? cause.message : `${facts.id} could not be removed.`);
    }
  }, [client, facts.id]);

  if (removed)
    return (
      <SettingRow
        name={facts.id}
        hint="Removed. Its folder is deleted."
        dataAttributes={{ 'data-added-plugin': facts.id }}
      />
    );
  return (
    <SettingRow
      name={facts.id}
      hint={words === undefined ? undefined : <span data-added-state={facts.state}>{words}</span>}
      dataAttributes={{ 'data-added-plugin': facts.id }}
      control={() => (
        <Button
          type="button"
          size="sm"
          className="min-h-[44px]"
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} details of ${facts.id}`}
          onClick={() => setOpen(value => !value)}
        >
          Details
        </Button>
      )}
    >
      {facts.state === 'pending-approval' ? (
        <div
          className="flex flex-wrap items-baseline gap-x-xs pb-3 pl-panel pr-1 text-cell leading-base text-fg"
          data-added-pending=""
        >
          {ask === undefined ? (
            'Waiting for your yes.'
          ) : (
            <>
              <span>Approve it on</span>
              <Markdown {...references} className="inline" text={`^${ask}`} />
            </>
          )}
        </div>
      ) : null}
      {open ? (
        <div className="flex min-w-0 flex-col gap-2 pb-3 pl-panel pr-1" data-added-details={facts.id}>
          <p className="m-0 text-meta leading-base text-muted">Version {facts.version}</p>
          <p className="m-0 break-words text-meta leading-base text-muted">{facts.sourceWords}</p>
          {facts.reason === undefined ? null : (
            <p className="m-0 break-words text-meta leading-base text-muted">{facts.reason}</p>
          )}
          {facts.hooksUnshown.length === 0 ? null : (
            <p className="m-0 break-words text-meta leading-base text-muted" data-plugin-hooks-unshown="">
              It also asks for {facts.hooksUnshown.join(' and ')}: not shown anywhere yet.
            </p>
          )}
          {rowSlot}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-[44px]"
              onClick={() => void showLogs()}
              disabled={logs === 'busy'}
            >
              Logs
            </Button>
            <Button type="button" size="sm" className="min-h-[44px]" onClick={() => setRemoving('asking')}>
              Remove
            </Button>
          </div>
          {logs === undefined || logs === 'busy' ? null : (
            <pre
              className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words text-meta text-fg"
              data-added-logs=""
            >
              {logs.length === 0 ? `${facts.id} has written nothing.` : logs.join('\n')}
            </pre>
          )}
          {removing === undefined ? null : (
            <div
              role="alertdialog"
              aria-label={`Remove ${facts.id}?`}
              className="flex flex-col gap-2 kt-panel p-panel"
              data-added-remove=""
            >
              <p className="m-0 text-ui font-semibold text-fg">Remove {facts.id}?</p>
              <p className="m-0 text-cell leading-base text-fg">{REMOVE_WORDS}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="primary"
                  className="min-h-[44px]"
                  disabled={removing === 'busy'}
                  onClick={() => void remove()}
                >
                  Remove {facts.id}
                </Button>
                <Button
                  type="button"
                  className="min-h-[44px]"
                  disabled={removing === 'busy'}
                  onClick={() => setRemoving(undefined)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
      {problem === undefined ? null : (
        <p role="alert" className="m-0 pb-3 pl-panel pr-1 text-cell font-semibold text-err">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}

/** The group, drawn from plain values so every state can be rendered without a daemon. */
export function AddedGroup({
  view,
  asks,
  client,
  rowSlot,
}: {
  readonly view: PluginFactsView;
  readonly asks: ReadonlyMap<string, string>;
  readonly client: PluginClient;
  readonly rowSlot: (id: string) => ReactNode;
}) {
  if (view.status === 'unread')
    // Not read yet is NOT "none added": the group says it is still reading.
    return (
      <p className="m-0 px-1 text-cell text-muted" data-plugins-empty="" role="status">
        Reading this machine&rsquo;s plugin list&hellip;
      </p>
    );
  // A list this app does not trust runs nothing of it here: nothing is listed, the notice at the top says why.
  if (view.status === 'refused') return null;
  const added = view.plugins.filter(plugin => plugin.added);
  if (added.length === 0) return null;
  return (
    <SettingGroup label="Added by you">
      {added.map(facts => (
        <AddedRow key={facts.id} facts={facts} ask={asks.get(facts.id)} client={client} rowSlot={rowSlot(facts.id)} />
      ))}
    </SettingGroup>
  );
}

/** The group with what the app's loader read and what the daemon says each waiting plugin waits on. */
export function AddedByYou({
  client,
  daemon,
  rowSlot,
}: {
  readonly client: PluginClient;
  readonly daemon: string;
  readonly rowSlot: (id: string) => ReactNode;
}) {
  const view = usePluginFacts(daemon);
  const asks = useAsks(client, view.signedAt);
  return <AddedGroup view={view} asks={asks} client={client} rowSlot={rowSlot} />;
}

export const createAddedByYouPanel = (
  client: PluginClient,
  rowSlot: (daemon: string, id: string) => ReactNode,
): AppComponent<PanelProps> =>
  function AddedByYouPanel() {
    const place = useViewPlace();
    return place === null ? null : (
      <AddedByYou client={client} daemon={place.daemon} rowSlot={id => rowSlot(place.daemon, id)} />
    );
  };
