/**
 * THE SLOW-CONNECTION BANNER: one quiet line, drawn once at the frame root (a device view) while the link mode is
 * `saver`, with a link to the switch in Settings › This device. The link goes to the device settings route, which needs no machine: it
 * opens the selected machine's section when that machine is usable, and is itself the recovery page when it is not (a stopped
 * machine, or none paired), so Change never loops back to a stop page. It is a status, not an error: the connection works, it
 * is only slow, so it takes no warning tone.
 */

import { DEVICE_SETTINGS_HREF } from '@ferretry/app';
import { createElement, useSyncExternalStore } from 'react';
import type { LinkModePort } from '../../../contract/index.ts';

/** The words on the banner. */
export const LINK_BANNER_TEXT = 'Slow connection: saving data. Text first, voice on this phone.';
const LINK_BANNER_LINK = 'Change';

export interface LinkBannerPorts {
  readonly mode: LinkModePort;
}

function LinkBanner({ held, navigate }: { readonly held: LinkBannerPorts; readonly navigate: (to: string) => void }) {
  const mode = useSyncExternalStore(held.mode.subscribe, held.mode.linkMode, () => 'normal' as const);
  if (mode !== 'saver') return null;
  const href = DEVICE_SETTINGS_HREF;
  return createElement(
    'p',
    {
      role: 'status',
      'data-link-banner': '',
      className:
        'fy-shell-line fy-shell-line--info m-0 flex min-w-0 flex-wrap items-center gap-x-2 border-b border-border px-3 py-1.5 text-meta text-fg',
    },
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
        },
      },
      LINK_BANNER_LINK,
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
