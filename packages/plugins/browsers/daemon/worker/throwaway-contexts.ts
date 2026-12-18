/**
 * THE WORKER'S THROWAWAY BROWSER CONTEXTS: where a page that must keep nothing lives.
 *
 * Two kinds, one rule for when they end. An agent's `--incognito` page gets a context of its own. A SECURE ferret
 * (docs/browser-mode.md, "Secure mode") gets ONE context for all its pages, named by a key the daemon sends (the ferret's
 * session id), so a sign-in or local storage from one tab is there in the next explicit tab. Either way the context is
 * discarded when its LAST page closes, popups included: closing an opener never takes a surviving popup's storage with it,
 * and nothing outlives the final page.
 *
 * Over a minimal slice of Playwright's `BrowserContext`, so the lifecycle is provable without a browser.
 */

export interface ThrowawayPage {
  isClosed(): boolean;
}

export interface ThrowawayContext<P extends ThrowawayPage> {
  newPage(): Promise<P>;
  pages(): readonly P[];
  on(event: 'page', listener: (popup: P) => void): unknown;
  close(): Promise<unknown>;
}

export class ThrowawayContexts<P extends ThrowawayPage, C extends ThrowawayContext<P>> {
  private readonly byKey = new Map<string, C>();
  private readonly all = new Set<C>();

  constructor(
    private readonly create: () => Promise<C>,
    /** Told of a popup opened inside one of these contexts, so it is watched like any other page. */
    private readonly onPopup: (popup: P) => void,
  ) {}

  /** A new page in the context `key` names (made on first use), or in a context of its own when no key is given. */
  async open(key: string | undefined): Promise<P> {
    let own = key === undefined ? undefined : this.byKey.get(key);
    if (own === undefined) {
      own = await this.create();
      own.on('page', popup => this.onPopup(popup));
      this.all.add(own);
      if (key !== undefined) this.byKey.set(key, own);
    }
    return await own.newPage();
  }

  /** A page of `own` closed: when it was the last one, the context is discarded and its key forgotten. */
  closed(own: C): void {
    if (!this.all.has(own) || own.pages().some(each => !each.isClosed())) return;
    this.all.delete(own);
    for (const [key, held] of this.byKey) if (held === own) this.byKey.delete(key);
    void own.close().catch(() => undefined);
  }
}
