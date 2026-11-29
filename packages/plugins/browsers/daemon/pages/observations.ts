import type { BrowserPageSummary } from '../../contract/wire/browser.ts';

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
