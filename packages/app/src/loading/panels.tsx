import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FrameView } from '../plugin-kit/frame-view.ts';
import type { PanelRef } from '../layout/engine.ts';
import { useOptionalShell } from '../shell/context.tsx';
import type { LoadedPlugin } from './daemon-loader.ts';
import { framePaint } from './paint.ts';
import { PluginFrame, type PluginFrameFailure } from './plugin-frame.tsx';
import type { LoadingHub } from './hub.ts';
import type { HookAttachment, HookBus } from '../hooks/bus.ts';
import { Reported } from '../ui/reported.tsx';
import type { Described, FramePaint, ToFrame } from './wall-wire.ts';

/**
 * WHERE A FETCHED HALF'S PANELS APPEAR (docs/code-plugins.md § Panel hook). A built-in half's panels are drawn by the
 * shell from the compiled manifests; a half FETCHED from a daemon is not in them, so its panels come from this module:
 * a hidden frame per fetched half reads what the half's manifest says it offers ({@link DescribeHosts}), and each panel
 * the half offers is then a {@link PanelRef} flagged `walled`, drawn in the slot by {@link FetchedPanel} as a frame —
 * ONLY ON THE DAEMON THAT SERVED IT: every list here is per daemon, so a plugin of one machine never shows on another's
 * ferrets.
 */

const HEIGHT = { min: 40, max: 4000, start: 240 } as const;

/** The frame's paint, re-read when the page's theme changes (mode, palette or style). */
const readPaint = (): FramePaint => {
  const root = document.documentElement;
  // The ink and the font the page reads in are the BODY's (the root only carries the tokens, which the body inherits).
  return framePaint(document.body ?? root, root.dataset.mode === 'dark' ? 'dark' : 'light');
};

export function useFramePaint(): FramePaint {
  const [paint, setPaint] = useState<FramePaint>(readPaint);
  useEffect(() => {
    const observer = new MutationObserver(() => setPaint(readPaint()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-mode', 'data-palette', 'data-style', 'data-theme', 'class', 'style'],
    });
    return () => observer.disconnect();
  }, []);
  return paint;
}

/** What a loaded plugin's panels in `slot` are, as the layout engine's rows with a flag. */
function walledPanelsOf(plugins: readonly LoadedPlugin[], slot: string): readonly PanelRef[] {
  return plugins
    .flatMap(plugin => {
      const { described, resolution, entry } = plugin;
      if (resolution.kind !== 'fetched' || described === undefined || 'failed' in described) return [];
      return described.panels
        .filter(panel => panel.slot === slot)
        .map((panel): PanelRef => ({ plugin: entry.id, id: panel.id, slot, order: panel.order, walled: true }));
    })
    .sort((a, b) => a.order - b.order || a.plugin.localeCompare(b.plugin));
}

/**
 * A slot the layout NAMES shows exactly what it lists, in the list's order: the compiled panels it placed (named by their bare
 * id) and the fetched ones it invites, which join only by their QUALIFIED name (`plugin.id`, never a bare id a built-in panel
 * could also have) and are interleaved with the compiled ones where the list puts them. One the list does not name never
 * joins uninvited. The sort is stable, so panels sharing one name keep their order.
 */
export function inListOrder(
  named: readonly string[],
  placed: readonly PanelRef[],
  walled: readonly PanelRef[],
): readonly PanelRef[] {
  const at = (panel: PanelRef): number =>
    named.indexOf(panel.walled === true ? `${panel.plugin}.${panel.id}` : panel.id);
  return [...placed, ...walled].filter(panel => at(panel) >= 0).sort((a, b) => at(a) - at(b));
}

/** The walled panels of `slot` on `daemon`, re-read whenever the daemon's list or a half's description changes. */
export function useWalledPanels(daemon: string | undefined, slot: string): readonly PanelRef[] {
  const hub = useOptionalShell()?.runtime.loading;
  useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const plugins = daemon === undefined ? undefined : hub?.plugins(daemon);
  // A slot a security-path (or shipped) plugin owns is never filled by sealed code, whatever a half's manifest says.
  const open = hub?.slotOpen(slot) ?? false;
  return useMemo(() => (plugins === undefined || !open ? NONE : walledPanelsOf(plugins, slot)), [plugins, slot, open]);
}
const NEVER = () => () => undefined;
const ZERO = () => 0;
const NONE: readonly PanelRef[] = [];

/** One walled panel of one plugin on one daemon: a sealed frame that fills the panel's place. */
export function FetchedPanel({
  daemon,
  plugin,
  panel,
  subject,
}: {
  readonly daemon: string;
  readonly plugin: string;
  readonly panel: string;
  readonly subject?: string;
}) {
  return (
    <FetchedView
      daemon={daemon}
      plugin={plugin}
      view={{ section: 'panels', id: panel, props: subject === undefined ? {} : { subject } }}
    />
  );
}

/** One SDK view hosted by the daemon that supplied its verified half. */
export function FetchedView({
  daemon,
  plugin,
  view,
  fixedHeight,
  onUnavailable,
}: {
  readonly daemon: string;
  readonly plugin: string;
  readonly view: FrameView;
  /** Told why when this view cannot be drawn (not running here, or its frame failed): a host that replaced the page listens. */
  readonly onUnavailable?: (reason: string) => void;
  /** A box the app placed (an overlay): the frame fills exactly this height and ignores what the half reports. */
  readonly fixedHeight?: number;
}) {
  const shell = useOptionalShell();
  const hub = shell?.runtime.loading;
  useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const paint = useFramePaint();
  const [height, setHeight] = useState<number>(HEIGHT.start);
  const [failure, setFailure] = useState<PluginFrameFailure | undefined>(undefined);
  const loaded = hub?.plugins(daemon).find(candidate => candidate.entry.id === plugin);
  const wall = hub?.wallOf(daemon);
  const resolution = loaded?.resolution;
  // A new half (a new hash) is a new frame and a fresh chance; the same half keeps its frame.
  const hash = resolution?.kind === 'fetched' ? resolution.hash : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `hash` is the trigger: a new half clears the last half's failure.
  useEffect(() => setFailure(undefined), [hash]);
  if (wall === undefined || resolution?.kind !== 'fetched' || loaded === undefined)
    return (
      <Reported onReported={onUnavailable} reason={`${plugin} is not running on this machine`}>
        <p className="fy-shell-line" role="status">
          This plugin is not running on this machine.
        </p>
      </Reported>
    );
  if (failure !== undefined)
    return (
      <Reported onReported={onUnavailable} reason={`${loaded.entry.id} stopped working`}>
        <p className="fy-shell-line fy-shell-line--warn" role="status">
          {loaded.entry.id} stopped working on this screen.
        </p>
      </Reported>
    );
  return (
    <PluginFrame
      key={`${plugin}:${resolution.hash}:${view.section}:${view.id}`}
      height={fixedHeight ?? Math.min(HEIGHT.max, Math.max(HEIGHT.min, height))}
      mode="mount"
      onFailed={setFailure}
      onResize={setHeight}
      paint={paint}
      view={view}
      pluginId={plugin}
      source={resolution.code}
      title={`${plugin} ${view.id}`}
      wall={wall}
    />
  );
}

/**
 * The hidden frames that read what each FETCHED half offers, one per (plugin, hash) of every connected daemon, drawn once
 * at the frame root. A frame that fails, or a half that does not build, is recorded on the plugin's row with its sentence.
 */
export function DescribeHosts({
  hub,
  daemons,
  bus,
}: {
  readonly hub: LoadingHub;
  readonly daemons: readonly string[];
  /** Where a half that offers hooks is attached while its frame lives; absent, a described frame is let go as before. */
  readonly bus?: HookBus;
}) {
  useSyncExternalStore(hub.subscribe, hub.version);
  const paint = useFramePaint();
  const started = useRef(new Set<string>());
  const attached = useRef(new Map<string, HookAttachment>());
  return (
    <>
      {daemons.flatMap(daemon => {
        const wall = hub.wallOf(daemon);
        const loader = hub.loaderOf(daemon);
        if (wall === undefined || loader === undefined) return [];
        return hub.plugins(daemon).flatMap(plugin => {
          const { resolution, entry } = plugin;
          if (resolution.kind !== 'fetched') return [];
          // A described half that offers hooks keeps its (hidden) frame: it is the plugin's side of every hook.
          const { described } = plugin;
          const keeps =
            bus !== undefined && described !== undefined && !('failed' in described) && described.hooks !== undefined;
          if (described !== undefined && !keeps) return [];
          const key = `${daemon}\u0000${entry.id}:${resolution.hash}`;
          const note = (described: NonNullable<LoadedPlugin['described']>): void => {
            started.current.delete(key);
            loader.noteDescribed(entry.id, resolution.hash, described);
          };
          return [
            <PluginFrame
              key={key}
              mode="describe"
              onDescribed={(described: Described) => note(described)}
              // Only the instance a request was sent through can answer it: this frame's own attachment, never the bus's.
              onHookResult={(id, result) => attached.current.get(key)?.answer(id, result)}
              onPost={post => {
                attached.current.get(key)?.detach();
                attached.current.delete(key);
                if (post === undefined || bus === undefined) return;
                attached.current.set(
                  key,
                  bus.attach(daemon, entry.id, {
                    post: request => post({ kind: 'hook', ...request } as ToFrame),
                  }),
                );
              }}
              onFailed={failure =>
                note({
                  failed: failure.kind === 'plugin' ? failure.reason : 'The client half did not start in its frame.',
                })
              }
              paint={paint}
              pluginId={entry.id}
              source={resolution.code}
              title={`${entry.id} (reading)`}
              wall={wall}
            />,
          ];
        });
      })}
    </>
  );
}
