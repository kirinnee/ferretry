import type { OverlayDecl } from '@ferretry/kernel/manifest';
import { type ReactNode, useSyncExternalStore } from 'react';
import { FetchedView } from '../loading/panels.tsx';
import type { LoadedPlugin } from '../loading/daemon-loader.ts';
import { useRuntimeVersion, useShell } from '../shell/context.tsx';
import { clampOverlay } from './decls.ts';

/** The most overlays on screen at once, whatever the home machine offers: the app is not a place to crowd. */
export const MAX_OVERLAYS = 3;

export interface PlacedOverlay {
  readonly plugin: string;
  readonly decl: OverlayDecl;
  readonly width: number;
  readonly height: number;
}

/** The overlays the plugins of the HOME machine offer, in declared order, sized inside the app's bounds. */
export function overlaysOf(
  plugins: readonly LoadedPlugin[],
  hidden: (plugin: string) => boolean,
): readonly PlacedOverlay[] {
  return plugins
    .flatMap(plugin => {
      const { described, resolution, entry } = plugin;
      if (resolution.kind !== 'fetched' || described === undefined || 'failed' in described || hidden(entry.id))
        return [];
      return (described.hooks?.overlays ?? []).map(decl => ({ plugin: entry.id, decl, ...clampOverlay(decl) }));
    })
    .sort(
      (a, b) =>
        (a.decl.order ?? 0) - (b.decl.order ?? 0) ||
        a.plugin.localeCompare(b.plugin) ||
        a.decl.id.localeCompare(b.decl.id),
    )
    .slice(0, MAX_OVERLAYS);
}

/** How an overlay's box is filled: by default the plugin's own sealed frame; a render check stands in plain content. */
type DrawOverlay = (overlay: PlacedOverlay, home: string) => ReactNode;
const drawFrame: DrawOverlay = (overlay, home) => (
  <FetchedView
    daemon={home}
    fixedHeight={overlay.height}
    plugin={overlay.plugin}
    view={{ section: 'overlays', id: overlay.decl.id, props: {} }}
  />
);

const place = (corner: OverlayDecl['corner']): Record<string, string> => ({
  ...(corner.startsWith('top')
    ? { top: 'calc(env(safe-area-inset-top, 0px) + 0.5rem)' }
    : { bottom: 'calc(env(safe-area-inset-bottom, 0px) + 0.5rem)' }),
  ...(corner.endsWith('left')
    ? { left: 'calc(env(safe-area-inset-left, 0px) + 0.5rem)' }
    : { right: 'calc(env(safe-area-inset-right, 0px) + 0.5rem)' }),
});

/**
 * THE OVERLAYS: floating frames a plugin of the person's HOME machine asked for, each in a corner box the app sizes and
 * places. Outside its box pointer events pass straight through to the page; the box is drawn over the page and under every
 * dialog, and it follows the home machine, not the one on screen, so switching machines changes nothing here. A machine
 * that is not home draws none. Nothing here can draw outside its box: the frame is sealed and the box clips it.
 */
export function OverlayLayer({ draw = drawFrame }: { readonly draw?: DrawOverlay } = {}) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  useSyncExternalStore(runtime.home.subscribe, runtime.home.version);
  useSyncExternalStore(runtime.loading.subscribe, runtime.loading.version);
  const home = runtime.home.get();
  if (home === undefined) return null;
  const overlays = overlaysOf(runtime.loading.plugins(home), plugin => runtime.uiHidden(home, plugin));
  if (overlays.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-30" data-plugin-overlays="">
      {overlays.map(overlay => (
        <div
          key={`${overlay.plugin}.${overlay.decl.id}`}
          className="pointer-events-auto absolute overflow-hidden rounded-control border border-border-soft bg-surface shadow-sm"
          data-plugin-overlay={`${overlay.plugin}.${overlay.decl.id}`}
          data-corner={overlay.decl.corner}
          style={{
            width: `min(${overlay.width}px, calc(100vw - 1rem))`,
            height: `${overlay.height}px`,
            ...place(overlay.decl.corner),
          }}
        >
          {draw(overlay, home)}
        </div>
      ))}
    </div>
  );
}
