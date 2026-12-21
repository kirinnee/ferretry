import type { BrowserContext, Page } from 'playwright-core';
import type { WorkerMemory } from './memory.ts';

/** How long one page may take to say which target it is, or to be woken: a page that cannot answer never stops a worker. */
const PAGE_WAIT_MS = 5_000;

export interface AdoptPorts {
  readonly targetId: (page: Page) => Promise<string>;
  readonly within: <T>(ms: number, work: Promise<T>) => Promise<T>;
}

/** The pages of a Chrome another worker drove, each with the id the daemon already knows it by (`memory.ts`). */
export async function adoptedIds(
  profile: BrowserContext,
  memory: WorkerMemory,
  ports: AdoptPorts,
): Promise<WeakMap<Page, string>> {
  const ids = new WeakMap<Page, string>();
  await Promise.all(
    profile.pages().map(async page => {
      const target = await ports.within(PAGE_WAIT_MS, ports.targetId(page)).catch(() => '');
      const id = Object.hasOwn(memory.pages, target) ? memory.pages[target] : undefined;
      if (id !== undefined) ids.set(page, id);
    }),
  );
  return ids;
}

/** A worker that died in the middle of a capture left its pages frozen, and the size it gave them went with it. */
export async function wakePages(
  pages: readonly Page[],
  ports: Pick<AdoptPorts, 'within'> & { readonly wake: (page: Page) => Promise<void> },
): Promise<void> {
  await Promise.all(pages.map(async page => await ports.within(PAGE_WAIT_MS, ports.wake(page)).catch(() => undefined)));
}
