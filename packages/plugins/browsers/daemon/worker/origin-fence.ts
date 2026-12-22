import type { Page } from 'playwright-core';
/** The machine's password window sends requests only to its approved HTTPS origin, including every redirect hop. */
export interface FenceSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: 'Fetch.requestPaused', listener: (event: { requestId: string; request: { url: string } }) => void): unknown;
}

export class OriginFence {
  #stopped = false;
  constructor(readonly origin: string) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password)
      throw new Error('The password window needs an approved HTTPS origin.');
  }

  check(): void {
    if (this.#stopped) throw new Error('The password window attempted to leave its approved origin.');
  }

  async install(session: FenceSession, page?: Page): Promise<void> {
    if (page !== undefined)
      await page.context().route('**/*', async route => {
        try {
          // A form cannot escape the page fence by opening a popup or submitting into another frame.
          if (route.request().frame() === page.mainFrame()) return await route.fallback();
        } catch {
          // Worker requests with no page frame are unverified destinations too.
        }
        this.#stopped = true;
        try {
          await route.abort();
        } finally {
          // These windows own their fresh context; close a refused popup with its opener so no session survives the stop.
          await page
            .context()
            .close()
            .catch(() => undefined);
        }
      });
    session.on('Fetch.requestPaused', event => {
      let allowed = false;
      try {
        const url = new URL(event.request.url);
        allowed = !this.#stopped && url.origin === this.origin && !url.username && !url.password;
      } catch {
        // An unreadable destination refuses the request too.
      }
      if (!allowed) this.#stopped = true;
      void session
        .send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
          requestId: event.requestId,
          ...(allowed ? {} : { errorReason: 'BlockedByClient' }),
        })
        .catch(() => {
          this.#stopped = true;
        });
    });
    // CDP pauses every request, including redirect hops. Playwright route handlers alone do not guard redirect chains.
    await session.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  }
}
