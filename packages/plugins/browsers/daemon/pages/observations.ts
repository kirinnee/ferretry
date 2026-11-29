import type { BrowserPageSnapshot, BrowserPageSummary } from '../../contract/wire/browser.ts';

/** Page lists can finish out of order across independent page queues. Newer observations win. */
export class PageObservations extends Map<string, BrowserPageSummary> {
  generation = 0;
  private readonly seenAt = new Map<string, number>();

  constructor(pages: readonly BrowserPageSummary[]) {
    super();
    this.record(pages);
  }

  /** A list that began at `before` may neither replace nor end a page observed since then. */
  record(pages: readonly BrowserPageSummary[], before?: number): BrowserPageSummary[] {
    const generation = ++this.generation;
    for (const page of pages) {
      if (before !== undefined && (this.seenAt.get(page.id) ?? 0) > before) continue;
      // Both fresh lists and capture-withheld act replies can omit Chrome's asynchronously resolved opener.
      // Keep known lineage for this lifetime; delete() forgets it when the page ends.
      const openerId = page.openerId ?? this.get(page.id)?.openerId;
      this.set(page.id, openerId === undefined ? page : { ...page, openerId });
      this.seenAt.set(page.id, generation);
    }
    if (before === undefined) return [];
    const present = new Set(pages.map(page => page.id));
    return [...this.values()].filter(page => !present.has(page.id) && (this.seenAt.get(page.id) ?? 0) <= before);
  }

  override delete(pageId: string): boolean {
    this.seenAt.delete(pageId);
    return super.delete(pageId);
  }
}

/**
 * The page a STATUS reports, and nothing an action added to it. What an action acted on, the text it
 * read and the screenshot it took belong to that one response: carried into the remembered snapshot
 * they made every later status fail the strict wire schema (`actedPageId` is not a status field), and
 * kept a multi-megabyte screenshot alive for the life of the browser.
 */
export function pageOf(result: BrowserPageSnapshot): BrowserPageSnapshot {
  return {
    url: result.url,
    title: result.title,
    pages: result.pages,
    activePageId: result.activePageId,
    pageState: result.pageState,
    ...(result.pageError === undefined ? {} : { pageError: result.pageError }),
    canGoBack: result.canGoBack,
    canGoForward: result.canGoForward,
  };
}
