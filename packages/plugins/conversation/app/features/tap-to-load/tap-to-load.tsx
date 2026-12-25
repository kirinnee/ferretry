/**
 * HEAVY CONTENT ON TAP (D5c). In the high performance mode (`linkModePort()` says `saver`: the link is slow) a picture,
 * a `fy-render` block, an attached file or a terminal preview is drawn as one button, "Tap to load (≈ 340 KB)", and its
 * bytes are asked for only when the person taps it. In the normal mode it returns its children with no wrapper element, so
 * the chat is drawn exactly as it was. When the link turns slow while the chat is open, only what was not asked for yet
 * becomes a button: what is drawn stays (`keep-drawn.ts`).
 *
 * The mode is read through Connections' contract port and nothing else (read-only: this file never publishes it).
 */

import { linkModePort, type LinkMode } from '@ferretry/plugin-connections/contract';
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { TapAboveContext, useKeepDrawn } from './keep-drawn.ts';

/** The mode now, and a re-render when it changes. */
const useLinkMode = (): LinkMode => {
  const port = linkModePort();
  return useSyncExternalStore(port.subscribe, port.linkMode, port.linkMode);
};

/** "≈ 340 KB", "≈ 2.1 MB", or nothing for an unknown or empty size. */
export const sizeHint = (bytes: number | undefined): string => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1_000_000) return ` (≈ ${Math.max(1, Math.round(bytes / 1_000))} KB)`;
  return ` (≈ ${(bytes / 1_000_000).toFixed(1)} MB)`;
};

/**
 * WHAT WAS TAPPED, AND WHAT WAS DRAWN, by the caller's own key, in memory only (never stored). A chat draws a row anew when its message
 * settles (live row to settled row, another React key), and a mounted `useState` is empty again: without this a person's tap is forgotten
 * and the words stand again. Two layers use it, the message's `TapToLoad` and one per picture inside it, each with its own key.
 * Bounded: the oldest go first. A part that FAILED reports no draw (`useKeepDrawn(false)`), so it is never remembered as drawn and
 * its button to ask again stays.
 */
const REMEMBERED_MAX = 300;
/** A key remembered from an earlier mount whose content reports nothing within this time is not surely drawn: it is forgotten. */
const FORGET_AFTER_MS = 1_000;
const remember = (set: Set<string>, key: string): void => {
  if (set.has(key)) return;
  set.add(key);
  if (set.size > REMEMBERED_MAX) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
};
const tappedKeys = new Set<string>();
const drawnKeys = new Set<string>();
/** Forget everything remembered (a test starts clean). */
export const forgetRemembered = (): void => {
  tappedKeys.clear();
  drawnKeys.clear();
};

export interface TapToLoadProps {
  /** Stands for this content across a fresh mount: a tap, and having been drawn, are remembered under it. Absent: the row's own state only. */
  readonly memory?: string | undefined;
  /** The whole sentence of the placeholder, when "Tap to load" alone would not tell what waits there (a look for the app). */
  readonly says?: string | undefined;
  /** What the placeholder is for, for the person who cannot see it: "image", "attachment", "terminal output". */
  readonly what: string;
  /** The size in bytes when the message carries it (it is only an estimate); absent says just "Tap to load". */
  readonly bytes?: number | undefined;
  readonly children: ReactNode;
}

/** The children in the normal mode; in the saver mode one "Tap to load" button until tapped, unless they are drawn already. */
export function TapToLoad({ what, bytes, memory, says, children }: TapToLoadProps) {
  const mode = useLinkMode();
  const { keep: keepAbove, tapped: tappedAbove } = useContext(TapAboveContext);
  const [tappedHere, setTapped] = useState(false);
  const tapped = tappedHere || tappedAbove || (memory !== undefined && tappedKeys.has(memory));
  /** How many parts of the children are drawn now; while there is one, they are not taken away. */
  const [drawn, setDrawn] = useState(0);
  const keep = useCallback(() => {
    setDrawn(count => count + 1);
    const letGoAbove = keepAbove();
    return () => {
      setDrawn(count => count - 1);
      letGoAbove();
    };
  }, [keepAbove]);
  const here = useMemo(() => ({ keep, tapped }), [keep, tapped]);
  // Whatever is not surely drawn NOW is forgotten. Drawn now: remembered. Drawn and then not any more (it failed, or was let go):
  // forgotten at once, so its button to ask again stays. Remembered from an earlier mount but reporting nothing yet: it has a second
  // to report (a picture far off the screen reports late), then it is forgotten too.
  const wasDrawn = useRef(0);
  const [, forgotten] = useState(0);
  useEffect(() => {
    if (memory === undefined) return;
    if (drawn > 0) {
      wasDrawn.current = drawn;
      remember(drawnKeys, memory);
      return;
    }
    if (wasDrawn.current > 0) {
      wasDrawn.current = 0;
      drawnKeys.delete(memory);
      return;
    }
    if (!drawnKeys.has(memory)) return;
    const timer = window.setTimeout(() => {
      drawnKeys.delete(memory);
      forgotten(count => count + 1);
    }, FORGET_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [drawn, memory]);
  const loaded = mode === 'normal' || tapped || drawn > 0 || (memory !== undefined && drawnKeys.has(memory));
  if (loaded)
    return <TapAboveContext.Provider value={here}>{children}</TapAboveContext.Provider>;
  return (
    <button
      aria-label={says ?? `Tap to load ${what}${sizeHint(bytes)}`}
      className="inline-flex min-h-[44px] items-center rounded-control border border-line px-3 text-meta text-muted hover:bg-surface-2 hover:text-fg"
      data-tap-to-load={what}
      onClick={() => {
        if (memory !== undefined) remember(tappedKeys, memory);
        setTapped(true);
      }}
      type="button"
    >
      {says ?? `Tap to load${sizeHint(bytes)}`}
    </button>
  );
}

/** A part drawn through {@link TapToLoad}: same props, same output in the normal mode. It is drawn at once from the message's own text. */
export const heavyOnTap = <P extends object>(what: string, Part: ComponentType<P>): ComponentType<P> => {
  function DrawnPart(props: P) {
    useKeepDrawn(true);
    return <Part {...props} />;
  }
  // biome-ignore lint/style/useComponentExportOnlyModules: a component factory, like `withLlmText`.
  return function HeavyOnTap(props: P) {
    return (
      <TapToLoad what={what}>
        <DrawnPart {...props} />
      </TapToLoad>
    );
  };
};
