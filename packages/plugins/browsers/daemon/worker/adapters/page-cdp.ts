import type { CDPSession, Page } from 'playwright-core';

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/** The page's own long-lived CDP session: every input, screencast and history read goes through it. */
export async function pageSession(page: Page): Promise<CDPSession> {
  let session = sessions.get(page);
  if (session === undefined) {
    session = page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  return await session;
}

/** What the acts that need DevTools directly may ask of a page. */
export interface PageCdp {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

const ports = new WeakMap<Page, PageCdp>();

/**
 * The page's CDP session, as the acts that need DevTools directly see it. It is ONE object per page: whoever keeps state beside a
 * page's port (the icon draw's "one at a time, remembered" rule) can only do so if the same page always answers with the same port.
 */
export async function cdpOf(page: Page): Promise<PageCdp> {
  const session = await pageSession(page);
  let port = ports.get(page);
  if (port === undefined) {
    port = {
      send: async (method, params) =>
        await (session as { send(m: string, p: unknown): Promise<unknown> }).send(method, params),
    };
    ports.set(page, port);
  }
  return port;
}
