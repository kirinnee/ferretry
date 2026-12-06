/**
 * THE BROWSER'S LINK MODE STORE: the store over this page's own clock, `localStorage`, drop log and
 * `navigator.connection`. The only place those globals are touched, so the store itself runs in a suite with none.
 *
 * The browser's hints are read each time a ping or a drop is heard, never listened for: the ping runs every 5 s, so a
 * new network is seen within one, and no extra page listener is held.
 */

import type { KeyValueStore } from '@ferretry/app';
import type { CarrierDropLog } from '../../lib/carrier-drops.ts';
import { browserLinkHints, LinkModeStore } from './link-mode-store.ts';

const browserStorage = (): KeyValueStore | null => {
  try {
    const candidate = (globalThis as { localStorage?: KeyValueStore }).localStorage;
    return candidate === undefined || candidate === null ? null : candidate;
  } catch {
    return null;
  }
};

export const browserLinkModeStore = (now: () => number, drops: Pick<CarrierDropLog, 'snapshot' | 'subscribe'>) =>
  new LinkModeStore({ now, drops, storage: browserStorage(), hints: browserLinkHints() });
