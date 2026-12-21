import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { Markdown } from '../prose/markdown.tsx';
import { useReferenceSurface } from '../references/reference-surface.tsx';
import { useOptionalShell } from '../shell/context.tsx';
import { Badge, type BadgeTone } from '../ui/primitives.tsx';
import type { LoadedPlugin } from './daemon-loader.ts';
import { sourceOf } from './resolver.ts';
import { unshownHooks } from '../hooks/wired.ts';

/**
 * SETTINGS › PLUGINS: what this machine says it runs, and where this app got each client half. One row per plugin of the
 * machine's SIGNED list — its id, version, where it came from (built in, or added by the owner), its state and the
 * daemon's reason — and the one thing this app adds: whether the half runs "from this app" (the signed bundle) or "from
 * the daemon" (fetched, hash-checked, walled). A plugin waiting for the owner's yes says so and names the agenda ask the
 * yes is given on (the ask is the daemon's: this page never approves anything).
 *
 * It reads the loader (`loading/hub.ts`), so it is the same list the panels draw from; it draws nothing a daemon's
 * unverified list said, because there is no unverified list here.
 */

const STATE_WORDS: Readonly<
  Record<LoadedPlugin['entry']['state'], { readonly label: string; readonly tone: BadgeTone }>
> = {
  running: { label: 'Running', tone: 'ok' },
  'pending-approval': { label: 'Pending your approval', tone: 'accent' },
  parked: { label: 'Parked', tone: 'warn' },
  stopped: { label: 'Stopped', tone: 'pend' },
};

/** The one sentence under a row about where its client half runs from. */
export function sourceLine(plugin: LoadedPlugin): string {
  const { resolution, described } = plugin;
  if (described !== undefined && 'failed' in described) return `Its screen could not start: ${described.failed}`;
  switch (resolution.kind) {
    case 'bundled':
      return 'Its screens run from this app.';
    case 'fetched':
      return resolution.from === 'cache'
        ? 'Its screens run from the daemon, in a sealed frame (kept on this device).'
        : 'Its screens run from the daemon, in a sealed frame.';
    case 'update-app':
    case 'failed':
      return resolution.why;
    case 'no-client':
      return 'It has no screens of its own.';
    case 'inactive':
      return 'Nothing of it runs in this app right now.';
  }
}

const hooksOf = (plugin: LoadedPlugin) =>
  plugin.described === undefined || 'failed' in plugin.described ? undefined : plugin.described.hooks;

/** `GET /v1/plugins/added`: only what this page reads — which plugin waits, and the ask it waits on. */
const AddedListSchema = z.object({
  plugins: z.array(z.object({ id: z.string(), pending: z.object({ ask: z.string().max(40).optional() }).optional() })),
});

const NEVER = () => () => undefined;
const ZERO = () => 0;

/** The agenda ask each waiting plugin is answered on, read from the daemon's own list of added plugins; none when it cannot be read. */
function useAsks(client: PluginClient | undefined, signedAt: string | undefined): ReadonlyMap<string, string> {
  const [asks, setAsks] = useState<ReadonlyMap<string, string>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when a new list arrives (`signedAt`), not on every render.
  useEffect(() => {
    if (client === undefined) return;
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

export function PluginsSettings({
  daemon,
  client,
  rowSlot,
}: {
  readonly daemon: string;
  readonly client?: PluginClient;
  readonly rowSlot?: (id: string) => ReactNode;
}) {
  const hub = useOptionalShell()?.runtime.loading;
  useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const snapshot = hub?.loaderOf(daemon)?.snapshot;
  const asks = useAsks(client, snapshot?.signedAt);
  const references = useReferenceSurface();
  if (snapshot === undefined || snapshot.status === 'unread')
    return (
      <p className="m-0 text-cell text-muted" data-plugins-empty="" role="status">
        Reading this machine&rsquo;s plugin list&hellip;
      </p>
    );
  return (
    <section className="flex min-w-0 flex-col gap-md" data-plugins-settings="">
      {snapshot.status === 'refused' ? (
        <p className="m-0 text-cell text-err" data-plugins-refused="" role="alert">
          This machine&rsquo;s plugin list was not trusted, so nothing it serves runs here: {snapshot.why}.
        </p>
      ) : null}
      {snapshot.why !== undefined && snapshot.status === 'ready' ? (
        <p className="m-0 text-cell text-muted" role="status">
          Showing the last list this app read ({snapshot.why}).
        </p>
      ) : null}
      <ul aria-label="Plugins on this machine" className="kt-groupcard m-0 list-none p-0">
        {snapshot.plugins.map(plugin => {
          const state = STATE_WORDS[plugin.entry.state];
          const ask = asks.get(plugin.entry.id);
          return (
            <li data-plugin-row={plugin.entry.id} key={plugin.entry.id}>
              <div className="kt-grouprow items-start">
                <span className="flex min-w-0 flex-1 flex-col gap-xs">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-xs gap-y-xs">
                    <span className="break-words text-ui font-semibold text-fg">{plugin.entry.id}</span>
                    <span className="text-meta text-muted">{plugin.entry.version}</span>
                    <Badge tone="pend">{plugin.entry.origin === 'added' ? 'Added' : 'Built in'}</Badge>
                    <Badge data-plugin-state={plugin.entry.state} tone={state.tone}>
                      {state.label}
                    </Badge>
                    {sourceOf(plugin.resolution) === undefined ? null : (
                      <Badge data-plugin-source={sourceOf(plugin.resolution)} tone="pend">
                        {sourceOf(plugin.resolution) === 'app' ? 'From this app' : 'From the daemon'}
                      </Badge>
                    )}
                  </span>
                  {plugin.entry.reason === undefined ? null : (
                    <span className="break-words text-meta leading-tight text-muted">{plugin.entry.reason}</span>
                  )}
                  <span className="break-words text-meta leading-tight text-muted">{sourceLine(plugin)}</span>
                  {unshownHooks(hooksOf(plugin)).length === 0 ? null : (
                    <span className="break-words text-meta leading-tight text-muted" data-plugin-hooks-unshown="">
                      It also asks for {unshownHooks(hooksOf(plugin)).join(' and ')}: not shown anywhere yet.
                    </span>
                  )}
                  {plugin.entry.state === 'pending-approval' ? (
                    <div
                      className="flex flex-wrap items-baseline gap-x-xs text-meta leading-tight text-fg"
                      data-plugin-pending=""
                    >
                      {ask === undefined ? (
                        'Waiting for your yes.'
                      ) : (
                        <>
                          <span>Waiting for your yes, on</span>
                          <Markdown {...references} className="inline" text={`^${ask}`} />
                        </>
                      )}
                    </div>
                  ) : null}
                </span>
                {plugin.entry.origin === 'added' ? rowSlot?.(plugin.entry.id) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
