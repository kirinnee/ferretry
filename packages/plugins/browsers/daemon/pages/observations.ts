import type { BrowserPageSummary } from '../../contract/wire/browser.ts';

/** Page lists can finish out of order across independent page queues. Only an older observation may be missing. */
export class PageObservations extends Map<string, BrowserPageSummary> {
  generation = 0;
  private readonly seenAt = new Map<string, number>();

  constructor(pages: readonly BrowserPageSummary[]) {
    super();
    this.record(pages);
  }

  /** Record positive sightings, then find omissions old enough for a list that began at `before` to end them. */
  record(pages: readonly BrowserPageSummary[], before?: number): BrowserPageSummary[] {
    const generation = ++this.generation;
    for (const page of pages) {
      this.set(page.id, page);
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
