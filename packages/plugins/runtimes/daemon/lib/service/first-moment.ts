/**
 * THE FIRST MOMENT AFTER A START, in which the published rows stand as they are. Logins answers the model catalogs built into
 * the release until it has read the published one, and rows made from those replace good ones with models and slots the login
 * does not have. So nothing the daemon publishes by itself goes over a manifest that reads; one publish at the end does all
 * that was asked. A change a person applies does not wait, and the end puts its rows right.
 *
 * It ends when the published catalog is in effect, or at {@link FIRST_MOMENT_MS} (no network, a read that hangs). A machine
 * with no manifest, or one that cannot be read, has no rows to lose: it is published at once.
 */
import type { ModelCatalogSources } from '../models/catalog.ts';

/** The longest the last rows stand. */
export const FIRST_MOMENT_MS = 3_000;

/** What a publish did. `held`: nothing, because the published rows stand; the end of the first moment does it. */
export type Published = 'applied' | 'unchanged' | 'skipped' | 'held';

export class FirstMoment {
  #over = false;
  readonly #ended = Promise.withResolvers<void>();

  /** Whether the published rows stand as they are for now. */
  get lasts(): boolean {
    return !this.#over;
  }

  end(): void {
    this.#over = true;
    this.#ended.resolve();
  }

  /** A publish for a caller who says afterwards that it is done: one that was held is done once the first moment has ended. */
  async whole(publish: () => Promise<Published | undefined>): Promise<void> {
    if ((await publish()) !== 'held') return;
    await this.#ended.promise;
    await publish();
  }
}

/** Whether Logins has read the published catalog: what it answers names it. Its other changes say nothing about that. */
export const publishedCatalogRead = (sources: Pick<ModelCatalogSources, 'catalogs'>): boolean =>
  Object.values(sources.catalogs).some(catalog => catalog.origin === 'published');
