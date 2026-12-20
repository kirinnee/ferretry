/**
 * The page the plugin-frame security test drives: the SHIPPED parent half (`PluginFrame`, `DaemonWall`, `framePaint`) over
 * two fake daemons, A and B, each with its own port that records every request it is asked to carry. Nothing here is a
 * gate: the gate is `loading/wall.ts`, and a request that reaches a port was admitted by it.
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type HookAttachment, HookBus } from '../../src/hooks/bus.ts';
import { useFramePaint } from '../../src/loading/panels.tsx';
import { PluginFrame, type PluginFrameFailure } from '../../src/loading/plugin-frame.tsx';
import { DaemonWall, type FetchedPluginPort } from '../../src/loading/wall.ts';
import type { Described } from '../../src/loading/wall-wire.ts';

type Name = 'A' | 'B';
interface Seen {
  readonly pluginId: string;
  readonly method: string;
  readonly path: string;
  readonly query?: unknown;
  readonly body?: unknown;
}
interface MountOptions {
  readonly id: string;
  readonly daemon: Name;
  readonly pluginId: string;
  readonly source: string;
  readonly mode: 'describe' | 'mount';
  readonly panel?: string;
  /** The view section to mount: a panel by default; `overlays` draws an overlay the half supplies. */
  readonly section?: 'panels' | 'overlays';
  readonly subject?: string;
  readonly deadlines?: { readonly readyMs: number; readonly stallMs: number; readonly describeMs?: number };
}

const ledger: Record<Name, Seen[]> = { A: [], B: [] };
/** Where a described frame's hooks are asked, one bus for the page: the same bus the app uses. */
const bus = new HookBus();
const attachments = new Map<string, HookAttachment>();
/** What each mounted frame actually posted as the result of a hook request, in order (what crossed the port, not what the app kept). */
const posted: { readonly mount: string; readonly id: number; readonly result: unknown }[] = [];
const listeners: Record<Name, Map<string, (event: string, payload: unknown) => void>> = {
  A: new Map(),
  B: new Map(),
};
const answers: Record<Name, (path: string) => { status: number; body: unknown }> = {
  A: () => ({ status: 200, body: { now: '2026-12-17T20:00:00.000Z' } }),
  B: () => ({ status: 200, body: { now: '2026-12-17T21:00:00.000Z' } }),
};

const portOf = (name: Name): FetchedPluginPort => ({
  request: async (pluginId, request) => {
    ledger[name].push({ pluginId, ...request });
    return answers[name](request.path);
  },
  listen: (pluginId, listener) => {
    listeners[name].set(pluginId, listener);
    return () => listeners[name].delete(pluginId);
  },
});
const walls: Record<Name, DaemonWall> = {
  A: new DaemonWall('daemon-a', portOf('A')),
  B: new DaemonWall('daemon-b', portOf('B')),
};

interface Outcome {
  described?: Described;
  rendered?: boolean;
  failure?: PluginFrameFailure;
  height?: number;
}
const outcomes: Record<string, Outcome> = {};
let setMounts: ((next: readonly MountOptions[]) => void) | undefined;
let current: readonly MountOptions[] = [];

function Harness() {
  const [mounts, set] = useState<readonly MountOptions[]>([]);
  setMounts = set;
  const [, bump] = useState(0);
  const note = (id: string, change: Partial<Outcome>): void => {
    outcomes[id] = { ...outcomes[id], ...change };
    bump(n => n + 1);
  };
  const paint = useFramePaint();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8 }}>
      {mounts.map(mount => (
        <div data-mount={mount.id} key={mount.id} style={{ border: '1px solid currentColor' }}>
          <PluginFrame
            {...(mount.deadlines === undefined ? {} : { deadlines: mount.deadlines })}
            height={outcomes[mount.id]?.height ?? 120}
            mode={mount.mode}
            onDescribed={described => note(mount.id, { described })}
            onHookResult={(id, result) => {
              posted.push({ mount: mount.id, id, result });
              attachments.get(mount.id)?.answer(id, result);
            }}
            onPost={post => {
              attachments.get(mount.id)?.detach();
              attachments.delete(mount.id);
              if (post !== undefined)
                attachments.set(
                  mount.id,
                  bus.attach(mount.daemon === 'A' ? 'daemon-a' : 'daemon-b', mount.pluginId, {
                    post: request => post({ kind: 'hook', ...request } as never),
                  }),
                );
            }}
            onFailed={failure => note(mount.id, { failure })}
            onRendered={() => note(mount.id, { rendered: true })}
            onResize={height => note(mount.id, { height: Math.min(600, Math.max(40, height)) })}
            paint={paint}
            view={
              mount.section === 'overlays'
                ? { section: 'overlays', id: mount.panel ?? '', props: {} }
                : {
                    section: 'panels',
                    id: mount.panel ?? '',
                    props: mount.subject === undefined ? {} : { subject: mount.subject },
                  }
            }
            pluginId={mount.pluginId}
            source={mount.source}
            title={`${mount.pluginId} ${mount.id}`}
            wall={walls[mount.daemon]}
          />
        </div>
      ))}
    </div>
  );
}

Reflect.set(window, '__harness', {
  ledger,
  outcomes,
  emit: (name: Name, pluginId: string, event: string, payload: unknown) =>
    listeners[name].get(pluginId)?.(event, payload),
  /** Whether daemon `name`'s port has a live event listener for `pluginId`. */
  listening: (name: Name, pluginId: string) => listeners[name].has(pluginId),
  setAnswer: (name: Name, answer: (path: string) => { status: number; body: unknown }) => {
    answers[name] = answer;
  },
  /** Asks plugin `pluginId` of daemon `name` to post-process `text`; a missing, slow or wrong answer reads as `null`. */
  postProcess: async (name: Name, pluginId: string, decl: string, text: string, limitMs?: number) =>
    (await bus.postProcess(name === 'A' ? 'daemon-a' : 'daemon-b', pluginId, decl, text, limitMs)) ?? null,
  select: (name: Name, pluginId: string, decl: string, subject?: string) =>
    bus.select(name === 'A' ? 'daemon-a' : 'daemon-b', pluginId, decl, subject),
  hookAvailable: (name: Name, pluginId: string) => bus.available(name === 'A' ? 'daemon-a' : 'daemon-b', pluginId),
  posted,
  /** A frame that posts a `hook-result` for a request id it was not sent: it arrives through ITS OWN attachment only. */
  forge: (mountId: string, id: number, result: unknown) => attachments.get(mountId)?.answer(id, result),
  mount: (options: MountOptions) => {
    current = [...current, options];
    setMounts?.(current);
  },
  unmount: (id: string) => {
    current = current.filter(mount => mount.id !== id);
    setMounts?.(current);
  },
  setMode: (mode: 'dark' | 'light') => {
    document.documentElement.dataset.mode = mode;
  },
});
createRoot(document.getElementById('root') as HTMLElement).render(<Harness />);
Reflect.set(window, '__ready', true);
