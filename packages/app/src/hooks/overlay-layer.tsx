import type { OverlayDecl } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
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

/** The app's line above every overlay (the taller, phone height): part of every box's size. */
const HEADER_PX = 44;
/** The gap the app keeps between boxes and from the edges of the area. */
const GAP_PX = 8;

/**
 * Sizes that keep the boxes of one area from ever touching each other, whatever was asked: one box per corner (the first in
 * order), each no wider than half the area less the gaps and no taller than half of what is left under the top strip. So a
 * box can never lie over another box's app line or Hide button, and none can reach past the area.
 */
export function fitOverlays(
  overlays: readonly PlacedOverlay[],
  area: { readonly width: number; readonly height: number },
  topStripPx: number,
  bottomStripPx: number,
): readonly PlacedOverlay[] {
  const seen = new Set<string>();
  const maxWidth = Math.max(48, Math.floor((area.width - 3 * GAP_PX) / 2));
  const maxHeight = Math.max(
    32,
    Math.floor((area.height - topStripPx - bottomStripPx - 3 * GAP_PX) / 2) - HEADER_PX - 2,
  );
  return overlays
    .filter(overlay => {
      if (seen.has(overlay.decl.corner)) return false;
      seen.add(overlay.decl.corner);
      return true;
    })
    .map(overlay => ({
      ...overlay,
      width: Math.min(overlay.width, maxWidth),
      height: Math.min(overlay.height, maxHeight),
    }));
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

/** The strip at the top of the main area that is never covered: a notice and "Use normal layout" are drawn there. */
const TOP_STRIP_PX = 56;
const TOP_STRIP = `${TOP_STRIP_PX}px`;
/**
 * The strip at the foot of the main area that is never covered either: a ferret's message box (a few lines and its chips)
 * sits there. Bottom boxes stand above it, so three overlays on one phone screen cannot hide the box a person types in.
 */
const BOTTOM_STRIP_PX = 192;
const BOTTOM_STRIP = `${BOTTOM_STRIP_PX}px`;

const place = (corner: OverlayDecl['corner']): Record<string, string> => ({
  ...(corner.startsWith('top') ? { top: TOP_STRIP } : { bottom: BOTTOM_STRIP }),
  ...(corner.endsWith('left')
    ? { left: 'calc(env(safe-area-inset-left, 0px) + 0.5rem)' }
    : { right: 'calc(env(safe-area-inset-right, 0px) + 0.5rem)' }),
});

/** Where the layer sits: the main page area, so the drawer, the machine picker, Settings and the bottom bar are never under it. */
interface Region {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const measure = (element: HTMLElement): Region => {
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
};

/** The rectangle of `element`, kept current as it moves or resizes; `undefined` until it is measured, or with no element. */
function useRegion(element: HTMLElement | null | undefined): Region | undefined {
  const [region, setRegion] = useState<Region | undefined>(undefined);
  useEffect(() => {
    if (element === null || element === undefined) {
      setRegion(undefined);
      return;
    }
    const update = (): void => setRegion(measure(element));
    update();
    const watcher = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    watcher?.observe(element);
    window.addEventListener('resize', update);
    return () => {
      watcher?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [element]);
  return region;
}

/**
 * THE OVERLAYS: floating frames a plugin of the person's HOME machine asked for, each in a corner box the app sizes and
 * places. What a person can reach is decided by the APP, not the plugin:
 *
 *   - the layer covers only the main page area (`region`): the drawer (machine picker, Settings entry), the phone title
 *     bar, the bottom bar and the side column are outside it and can never be under an overlay;
 *   - the top strip of that area is kept free (where a notice and "Use normal layout" are drawn), and the layer is not
 *     drawn at all on Settings (`hidden`);
 *   - it is under every dialog, so a passkey prompt and an approval sheet are always above it;
 *   - taps land only inside a box; everywhere else they pass straight through to the page;
 *   - each box carries a line the APP draws naming the plugin, and a Hide button, above the plugin's own frame.
 *
 * It follows the home machine, not the one on screen, so switching machines changes nothing here. A machine that is not
 * home draws none. The frame is sealed and the box clips it, so nothing draws outside its box.
 */
export function OverlayLayer({
  draw = drawFrame,
  region: element,
  hidden = false,
}: {
  readonly draw?: DrawOverlay;
  /** The main page area the layer is confined to; absent, the whole window (a render check). */
  readonly region?: HTMLElement | null;
  /** True where overlays are never drawn (Settings, a chrome-less screen). */
  readonly hidden?: boolean;
} = {}) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  useSyncExternalStore(runtime.home.subscribe, runtime.home.version);
  useSyncExternalStore(runtime.loading.subscribe, runtime.loading.version);
  const [hiding, setHiding] = useState<ReadonlySet<string>>(new Set());
  const region = useRegion(element);
  const home = runtime.home.get();
  if (hidden || home === undefined) return null;
  // Asked for a region but not measured yet: nothing is drawn rather than drawn somewhere it should not be.
  if (element !== undefined && element !== null && region === undefined) return null;
  const area = region ?? { width: window.innerWidth, height: window.innerHeight };
  const overlays = fitOverlays(
    overlaysOf(runtime.loading.plugins(home), plugin => runtime.uiHidden(home, plugin)),
    area,
    TOP_STRIP_PX,
    BOTTOM_STRIP_PX,
  ).filter(overlay => !hiding.has(`${overlay.plugin}.${overlay.decl.id}`));
  if (overlays.length === 0) return null;
  return (
    <div
      className="pointer-events-none fixed z-30 overflow-hidden"
      data-plugin-overlays=""
      style={
        region === undefined
          ? { inset: 0 }
          : { left: region.left, top: region.top, width: region.width, height: region.height }
      }
    >
      {overlays.map(overlay => {
        const name = `${overlay.plugin}.${overlay.decl.id}`;
        return (
          <div
            key={name}
            className="pointer-events-auto absolute flex flex-col overflow-hidden rounded-control border border-border-soft bg-surface shadow-sm"
            data-plugin-overlay={name}
            data-corner={overlay.decl.corner}
            style={{
              width: `${overlay.width}px`,
              maxWidth: 'calc(100% - 1rem)',
              ...place(overlay.decl.corner),
            }}
          >
            <div
              className="flex h-7 shrink-0 items-center gap-1 border-b border-border-soft bg-surface-2 px-2 text-meta text-muted max-md:h-11"
              data-overlay-attribution=""
            >
              {/* The plugin's NAME is the part that matters, so it comes first and is the last thing to be cut; the words
                  "From plugin" are the first thing dropped when there is no room (the box is a few dozen px wide). */}
              <span className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden whitespace-nowrap">
                <strong className="min-w-0 truncate font-semibold text-fg" data-overlay-plugin="">
                  {overlay.plugin}
                </strong>
                <span className="shrink-[100] overflow-hidden text-ellipsis" data-overlay-from="">
                  · from plugin
                </span>
              </span>
              <button
                aria-label={`Hide the ${overlay.plugin} overlay`}
                className="fy-btn fy-btn--quiet h-full px-2 text-meta"
                data-overlay-hide=""
                onClick={() => setHiding(current => new Set(current).add(name))}
                type="button"
              >
                Hide
              </button>
            </div>
            <div className="min-h-0 overflow-hidden" style={{ height: `${overlay.height}px` }}>
              {draw(overlay, home)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
