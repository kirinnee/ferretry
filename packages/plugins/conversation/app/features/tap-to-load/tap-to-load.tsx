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
  useMemo,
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

export interface TapToLoadProps {
  /** What the placeholder is for, for the person who cannot see it: "image", "attachment", "terminal output". */
  readonly what: string;
  /** The size in bytes when the message carries it (it is only an estimate); absent says just "Tap to load". */
  readonly bytes?: number | undefined;
  readonly children: ReactNode;
}

/** The children in the normal mode; in the saver mode one "Tap to load" button until tapped, unless they are drawn already. */
export function TapToLoad({ what, bytes, children }: TapToLoadProps) {
  const mode = useLinkMode();
  const { keep: keepAbove, tapped: tappedAbove } = useContext(TapAboveContext);
  const [tappedHere, setTapped] = useState(false);
  const tapped = tappedHere || tappedAbove;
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
  if (mode === 'normal' || tapped || drawn > 0)
    return <TapAboveContext.Provider value={here}>{children}</TapAboveContext.Provider>;
  return (
    <button
      aria-label={`Tap to load ${what}${sizeHint(bytes)}`}
      className="inline-flex min-h-[44px] items-center rounded-control border border-line px-3 text-meta text-muted hover:bg-surface-2 hover:text-fg"
      data-tap-to-load={what}
      onClick={() => setTapped(true)}
      type="button"
    >
      {`Tap to load${sizeHint(bytes)}`}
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

/** red-run stand-in: the old code remembers nothing. */
export const forgetRemembered = (): void => undefined;
