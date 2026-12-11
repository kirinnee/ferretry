/**
 * THE SLOW-CONNECTION BANNER: one quiet line, drawn once at the frame root (a device view) while the link mode is
 * `saver`. It says what it does, WHY it is there (the real trigger, or that the person turned it on), links to the switch
 * and can be dismissed.
 *
 * It takes its turn through the shell's banner arbiter like every banner (one at a time, `@ferretry/app` banner queue),
 * as a banner of the DEVICE, not of one machine. A dismissal is remembered on this device until the link is no longer slow;
 * the next time it turns slow the banner is back, because that is a new thing to say.
 *
 * Change opens exactly the Slow connection switch: it goes to the device settings route, which needs no machine (it opens
 * the selected machine's section when that machine is usable, and is itself the recovery page when it is not), and asks the
 * switch to bring itself into view. It is a status, not an error: the connection works, it is only slow, so it takes no
 * warning tone.
 */

import { DEVICE_BANNER_SCOPE, DEVICE_SETTINGS_HREF, useBanner } from '@ferretry/app';
import { X } from 'lucide-react';
import { createElement, useEffect, useSyncExternalStore } from 'react';
import type { LinkModePort } from '../../../contract/index.ts';
import { SLOW_RTT_MS } from './detector.ts';
import type { LinkModeSetting } from './link-mode-store.ts';
import { askToRevealSlowConnection } from './reveal.ts';

/** The words on the banner. */
export const LINK_BANNER_TEXT = 'Slow connection: saving data. Text first, voice on this phone.';
const LINK_BANNER_LINK = 'Change';
const LINK_BANNER_DISMISS = 'Hide this message';

const seconds = (ms: number): string => String(ms / 1000);

/** WHEN it comes up, from the detector's own numbers so the words cannot drift from the rule. */
export const LINK_BANNER_WHY_AUTO = `Shown because this connection looks slow: replies take ${seconds(SLOW_RTT_MS)} s or more, or it keeps dropping.`;
export const LINK_BANNER_WHY_ON = 'Shown because you set Slow connection to Always on.';

interface LinkBannerSource extends LinkModePort {
  /** What the person chose: follow the measurement, or force the mode. */
  setting(): LinkModeSetting;
  /** Calls `listener` when the mode or the switch changes (the switch can change with the mode staying the same). */
  subscribeView(listener: () => void): () => void;
}

export interface LinkBannerPorts {
  readonly mode: LinkBannerSource;
}

function LinkBanner({ held, navigate }: { readonly held: LinkBannerPorts; readonly navigate: (to: string) => void }) {
  const mode = useSyncExternalStore(held.mode.subscribeView, held.mode.linkMode, () => 'normal' as const);
  const setting = useSyncExternalStore(held.mode.subscribeView, held.mode.setting, () => 'auto' as const);
  const saver = mode === 'saver';
  const { turn, dismiss, restore } = useBanner(DEVICE_BANNER_SCOPE, 'slow-link', saver);
  // The link is fine again: what the person dismissed is over, so the next slow spell is told afresh.
  useEffect(() => {
    if (!saver) restore();
  }, [saver, restore]);
  if (!saver || !turn) return null;
  const href = DEVICE_SETTINGS_HREF;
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
      createElement(
        'p',
        { className: 'm-0 flex min-w-0 flex-wrap items-center gap-x-2' },
        createElement('span', { className: 'min-w-0' }, LINK_BANNER_TEXT),
        createElement(
          'a',
          {
            href,
            'data-link-banner-link': '',
            className: 'inline-flex min-h-[44px] items-center text-accent underline',
            onClick: (event: { preventDefault: () => void; metaKey?: boolean; ctrlKey?: boolean }) => {
              if (event.metaKey === true || event.ctrlKey === true) return;
              event.preventDefault();
              navigate(href);
              askToRevealSlowConnection();
            },
          },
          LINK_BANNER_LINK,
        ),
      ),
      createElement(
        'p',
        { className: 'm-0 text-muted', 'data-link-banner-why': '' },
        setting === 'on' ? LINK_BANNER_WHY_ON : LINK_BANNER_WHY_AUTO,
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
  return function LinkBannerView({ navigate }: { readonly navigate: (to: string) => void }) {
    const held = ports();
    return held === undefined ? null : createElement(LinkBanner, { held, navigate });
  };
}
