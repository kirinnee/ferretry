import { type IconSession, SeenIcons } from './favicon-seen.ts';

/** The part of a Playwright browser context this needs. */
export interface IconWatchContext<Page> {
  newCDPSession(page: Page): Promise<unknown>;
}

/**
 * Starts the icon watcher for `page` on a DevTools session of ITS OWN.
 *
 * The watcher asks Chrome to buffer at most a little of any response (`Network.enable` with {@link BUFFER_LIMITS}), and Chrome
 * applies a client's buffer limits to that client's agent: a bare `Network.enable` on the same session (the page's network
 * emulation sends one when it applies or resets) puts Chromium's much larger defaults back. Sharing the worker's page session
 * would let normal operation lift the cap, so the watcher gets its own, and nothing else ever speaks on it.
 */
export async function openIconWatch<Page>(
  context: IconWatchContext<Page>,
  page: Page,
  finished?: () => void,
): Promise<SeenIcons> {
  const seen = new SeenIcons((await context.newCDPSession(page)) as IconSession, finished);
  await seen.attach();
  return seen;
}
