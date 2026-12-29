import type { Browser } from 'playwright-core';

/** What a page's own session answers of its target. */
export const LONE_TARGET = { targetInfo: { targetId: 'page' } };
/** A browser none of whose pages has a frame in a process of its own. */
export const loneBrowser = (): Browser =>
  ({
    newBrowserCDPSession: async () => ({ on: () => undefined, send: async () => ({ targetInfos: [] }) }),
  }) as unknown as Browser;
