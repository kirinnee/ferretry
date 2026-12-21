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

/** The page's CDP session, as the acts that need DevTools directly see it. */
export async function cdpOf(
  page: Page,
): Promise<{ send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown> }> {
  const session = await pageSession(page);
  return {
    send: async (method, params) =>
      await (session as { send(m: string, p: unknown): Promise<unknown> }).send(method, params),
  };
}
