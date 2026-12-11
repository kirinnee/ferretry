/**
 * THE SLOW-CONNECTION BANNER: one quiet line, drawn once at the frame root (a device view) while the link mode is
 * `saver`. It says what it does and WHY it is there — only what was measured — and can be dismissed.
 *
 * It takes its turn through the shell's banner arbiter like every banner (one at a time, `@ferretry/app` banner queue),
 * as a banner of the DEVICE, not of one machine. A dismissal lasts for THIS VISIT: a reload shows the banner again while
 * the link is still slow. Within the visit it also comes back once the link was fine and then slow again, because that is
 * a new thing to say. The mode is always automatic, so there is no switch to link to. It is a status, not an error: the
 * connection works, it is only slow, so it takes no warning tone.
 */

import { DEVICE_BANNER_SCOPE, useBanner } from '@ferretry/app';
import { X } from 'lucide-react';
import { createElement, useEffect, useSyncExternalStore } from 'react';
import type { LinkModePort } from '../../../contract/index.ts';
import { DROPS_WINDOW_MS, type LinkReason } from './detector.ts';

/** The words on the banner. */
export const LINK_BANNER_TEXT = 'Slow connection: saving data. Text first, voice on this phone.';
const LINK_BANNER_DISMISS = 'Hide this message';

const seconds = (ms: number): string => (ms / 1000).toFixed(1);

/** What the detector measured when it turned on, as words that follow "because". */
export const linkReasonWords = (reason: LinkReason | undefined): string => {
  if (reason?.kind === 'slow') return `replies take about ${seconds(reason.medianMs)} s`;
  if (reason?.kind === 'drops')
    return `the connection dropped ${String(reason.outages)} times in ${String(DROPS_WINDOW_MS / 60_000)} minutes`;
  return 'this device says its network is slow, or saving data is on';
};

/** The one line that says why the banner is up. */
export const linkBannerWhy = (reason: LinkReason | undefined): string => `Shown because ${linkReasonWords(reason)}.`;

interface LinkBannerSource extends LinkModePort {
  /** Why the mode is on; `undefined` while it is off. */
  reason(): LinkReason | undefined;
}

export interface LinkBannerPorts {
  readonly mode: LinkBannerSource;
}

/** Whether this document has already taken back a dismissal an earlier visit left behind. */
let visitStarted = false;

/** Test-only: start a new visit, as a reload does. */
export const newVisitForTest = (): void => {
  visitStarted = false;
};

function LinkBanner({ held }: { readonly held: LinkBannerPorts }) {
  const mode = useSyncExternalStore(held.mode.subscribe, held.mode.linkMode, () => 'normal' as const);
  const saver = mode === 'saver';
  const { turn, dismiss, restore } = useBanner(DEVICE_BANNER_SCOPE, 'slow-link', saver);
  // A dismissal is for this visit: the first draw of a document takes back one an earlier visit left behind.
  useEffect(() => {
    if (visitStarted) return;
    visitStarted = true;
    restore();
  }, [restore]);
  // The link is fine again: what the person dismissed is over, so the next slow spell is told afresh.
  useEffect(() => {
    if (!saver) restore();
  }, [saver, restore]);
  if (!saver || !turn) return null;
  return createElement(
    'div',
    {
      role: 'status',
      'data-link-banner': '',
      className:
        'fy-shell-line fy-shell-line--info m-0 flex min-w-0 items-center gap-x-2 border-b border-border px-3 py-1.5 text-meta text-fg',
    },
    createElement(
      'div',
      { className: 'flex min-w-0 flex-1 flex-col' },
      createElement('p', { className: 'm-0 min-w-0' }, LINK_BANNER_TEXT),
      createElement(
        'p',
        { className: 'm-0 text-muted', 'data-link-banner-why': '' },
        linkBannerWhy(held.mode.reason()),
      ),
    ),
    createElement(
      'button',
      {
        type: 'button',
        'aria-label': LINK_BANNER_DISMISS,
        'data-link-banner-dismiss': '',
        onClick: dismiss,
        className:
          'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-control bg-transparent text-muted hover:bg-surface hover:text-fg',
      },
      createElement(X, { size: 16, 'aria-hidden': true }),
    ),
  );
}

/** The device view the frame mounts once. `ports` is read when drawn: `undefined` until the document's connect parts exist. */
export function linkBannerView(ports: () => LinkBannerPorts | undefined) {
  return function LinkBannerView(_props: { readonly navigate: (to: string) => void }) {
    const held = ports();
    return held === undefined ? null : createElement(LinkBanner, { held });
  };
}
