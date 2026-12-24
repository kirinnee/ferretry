/**
 * HEAVY CONTENT ON TAP (D5c). In the high performance mode (`linkModePort()` says `saver`: the link is slow) a picture,
 * a `fy-render` block, an attached file or a terminal preview is drawn as one button, "Tap to load (≈ 340 KB)", and its
 * bytes are asked for only when the person taps it. In the normal mode this is a NO-OP: it returns its children as they
 * are, with no wrapper element, so the chat is drawn exactly as it was.
 *
 * The mode is read through Connections' contract port and nothing else (read-only: this file never publishes it).
 */

import { linkModePort, type LinkMode } from '@ferretry/plugin-connections/contract';
import { type ComponentType, type ReactNode, useState, useSyncExternalStore } from 'react';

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
  /** The whole sentence of the placeholder, when "Tap to load" alone would not tell what waits there (a look for the app). */
  readonly says?: string | undefined;
  readonly children: ReactNode;
}

/** The children as they are in the normal mode; one "Tap to load" button until tapped in the saver mode. */
export function TapToLoad({ what, bytes, says, children }: TapToLoadProps) {
  const mode = useLinkMode();
  const [tapped, setTapped] = useState(false);
  if (mode === 'normal' || tapped) return <>{children}</>;
  return (
    <button
      aria-label={says ?? `Tap to load ${what}${sizeHint(bytes)}`}
      className="inline-flex min-h-[44px] items-center rounded-control border border-line px-3 text-meta text-muted hover:bg-surface-2 hover:text-fg"
      data-tap-to-load={what}
      onClick={() => setTapped(true)}
      type="button"
    >
      {says ?? `Tap to load${sizeHint(bytes)}`}
    </button>
  );
}

/** A part drawn through {@link TapToLoad}: same props, same output in the normal mode. */
export const heavyOnTap = <P extends object>(what: string, Part: ComponentType<P>): ComponentType<P> =>
  // biome-ignore lint/style/useComponentExportOnlyModules: a component factory, like `withLlmText`.
  function HeavyOnTap(props: P) {
    return (
      <TapToLoad what={what}>
        <Part {...props} />
      </TapToLoad>
    );
  };
