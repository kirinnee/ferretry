/**
 * THE SLOW-CONNECTION BANNER: one quiet line, drawn once at the frame root (a device view) while the link mode is
 * `saver`, with a link to the switch in Settings › This device. It is a status, not an error: the connection works, it
 * is only slow, so it takes no warning tone.
 */

import { deviceSettingsHref, type DaemonList } from '@ferretry/app';
import { createElement, useSyncExternalStore } from 'react';
import type { LinkModePort } from '../../../contract/index.ts';

/** The words on the banner. */
export const LINK_BANNER_TEXT = 'Slow connection: saving data. Text first, voice on this phone.';
const LINK_BANNER_LINK = 'Change';

export interface LinkBannerPorts {
  readonly mode: LinkModePort;
  readonly daemons: Pick<DaemonList, 'snapshot' | 'subscribe'>;
}

function LinkBanner({ held, navigate }: { readonly held: LinkBannerPorts; readonly navigate: (to: string) => void }) {
  const mode = useSyncExternalStore(held.mode.subscribe, held.mode.linkMode, () => 'normal' as const);
  const list = useSyncExternalStore(held.daemons.subscribe, held.daemons.snapshot, held.daemons.snapshot);
  // The switch lives in a machine's Settings › This device; with no machine paired there is nowhere to send a person.
  const daemon = list.selected ?? list.daemons[0]?.daemon;
  if (mode !== 'saver') return null;
  const href = daemon === undefined ? undefined : deviceSettingsHref(daemon);
  return createElement(
    'p',
    {
      role: 'status',
      'data-link-banner': '',
      className:
        'fy-shell-line fy-shell-line--info m-0 flex min-w-0 flex-wrap items-center gap-x-2 border-b border-border px-3 py-1.5 text-meta text-fg',
    },
    createElement('span', { className: 'min-w-0' }, LINK_BANNER_TEXT),
    href === undefined
      ? null
      : createElement(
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
