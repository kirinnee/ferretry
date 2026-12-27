import { useSyncExternalStore } from 'react';
import { unshownHooks } from '../hooks/wired.ts';
import { useOptionalShell } from '../shell/context.tsx';
import type { LoadedPlugin } from './daemon-loader.ts';
import { sourceOf } from './resolver.ts';

/**
 * WHAT THIS APP KNOWS OF EACH PLUGIN THE MACHINE LISTS, as plain words for Settings › Plugins (the one page). It reads the loader
 * (`loading/hub.ts`), the same signed list the panels draw from, and draws nothing a daemon's unverified list said. The kernel's
 * page uses it for the rows of the built-in plugins, and Plugin Host's two panels for what was added.
 */
export interface PluginFacts {
  readonly id: string;
  readonly version: string;
  readonly added: boolean;
  /** The machine's own state for it: `running` runs, `pending-approval` waits for the owner's yes, `parked` was set aside, `stopped` does not run. */
  readonly state: LoadedPlugin['entry']['state'];
  /** The machine's reason for a state that is not "running", in its words. */
  readonly reason?: string;
  /** Why its SCREEN does not show in this app although the machine runs it ("could not start", "update the app"); nothing when it shows or has none. */
  readonly screenProblem?: string;
  /** Where its screens run from, as one sentence. */
  readonly sourceWords: string;
  readonly source?: 'app' | 'daemon';
  /** What it asked for that nothing draws yet (`menu rows on task`). */
  readonly hooksUnshown: readonly string[];
}

/** The loader's reading of this machine's list, for a page: `unread` until it has been read once. */
export interface PluginFactsView {
  readonly status: 'unread' | 'ready' | 'refused';
  /** One sentence when `refused`, or `ready` from an older list this app kept (the last read failed on the way). */
  readonly why?: string;
  readonly signedAt?: string;
  readonly plugins: readonly PluginFacts[];
}

const NEVER = () => () => undefined;
const ZERO = () => 0;

function sourceWordsOf(plugin: LoadedPlugin): string {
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

/** The reason a screen is not shown although the machine says the plugin runs: only for those two failures, never for "no screens". */
function screenProblemOf(plugin: LoadedPlugin): string | undefined {
  const { resolution, described } = plugin;
  if (described !== undefined && 'failed' in described) return described.failed;
  return resolution.kind === 'update-app' || resolution.kind === 'failed' ? resolution.why : undefined;
}

export function factsOf(plugin: LoadedPlugin): PluginFacts {
  const hooks = plugin.described === undefined || 'failed' in plugin.described ? undefined : plugin.described.hooks;
  const source = sourceOf(plugin.resolution);
  const problem = screenProblemOf(plugin);
  return {
    id: plugin.entry.id,
    version: plugin.entry.version,
    added: plugin.entry.origin === 'added',
    state: plugin.entry.state,
    ...(plugin.entry.reason === undefined ? {} : { reason: plugin.entry.reason }),
    ...(problem === undefined || plugin.entry.state !== 'running' ? {} : { screenProblem: problem }),
    sourceWords: sourceWordsOf(plugin),
    ...(source === undefined ? {} : { source }),
    hooksUnshown: unshownHooks(hooks),
  };
}

/** What the loader read of `daemon`'s list: `unread` before the first read, and without a shell (a bare test) too. */
export function usePluginFacts(daemon: string): PluginFactsView {
  const hub = useOptionalShell()?.runtime.loading;
  useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO, hub?.version ?? ZERO);
  const snapshot = hub?.loaderOf(daemon)?.snapshot;
  if (snapshot === undefined) return { status: 'unread', plugins: [] };
  return {
    status: snapshot.status,
    ...(snapshot.why === undefined ? {} : { why: snapshot.why }),
    ...(snapshot.signedAt === undefined ? {} : { signedAt: snapshot.signedAt }),
    plugins: snapshot.plugins.map(factsOf),
  };
}
