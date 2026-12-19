/**
 * SETTINGS › THIS DEVICE › CONNECTION › SLOW CONNECTION: what the automatic link mode sees right now. There is nothing to
 * choose — the mode is always automatic — so this is one line, and when it is saving data it says why, in the indicator's words.
 */

import { useSyncExternalStore } from 'react';
import { linkReasonWords } from './link-indicator.tsx';
import type { LinkModeStore } from './link-mode-store.ts';

/** What the status line reads. */
export type LinkModeStatusSource = Pick<LinkModeStore, 'subscribe' | 'linkMode' | 'reason'>;

/** The one status line. */
const linkModeStatusLine = (source: LinkModeStatusSource): string =>
  source.linkMode() === 'saver'
    ? `Saving data now, because ${linkReasonWords(source.reason())}.`
    : 'Not saving data now: this connection looks fine.';

export function LinkModeStatus({ source }: { readonly source: LinkModeStatusSource }) {
  const line = useSyncExternalStore(
    source.subscribe,
    () => linkModeStatusLine(source),
    () => '',
  );
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-link-mode="">
      <h4 className="m-0 text-ui font-semibold text-fg">Slow connection</h4>
      <p className="m-0 text-meta leading-tight text-muted">
        Saves data by itself when this device’s connection is slow or keeps dropping.
      </p>
      <p role="status" className="m-0 text-meta leading-tight text-fg" data-link-mode-status="">
        {line}
      </p>
    </div>
  );
}
