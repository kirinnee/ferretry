import type { Redaction } from '@ferretry/kernel/contract';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { asksSource } from './adapters/asks-source.ts';
import { type RedactionGeneration, unchangingGeneration, workRedaction } from './adapters/redaction.ts';
import type { TopicResolution, WorkSource } from './lib/service.ts';
import { WorkSearchService } from './lib/service.ts';
import { relatedRoute, searchRoute, searchWorkTool } from './routes.ts';

export * from './lib/index.ts';

/** How long after start the work search builds its index: after the boot's own reads, before anyone searches. */
export const WORK_SEARCH_WARM_DELAY_MS = 5_000;

export interface SearchNeeds {
  readonly asks: Pick<AsksApiV2, 'find' | 'show' | 'search'>;
  readonly redaction: Redaction;
  /**
   * Names the set of secret values the redaction knows (see {@link RedactionGeneration}): a change rebuilds the index,
   * a failure to read it fails the search closed. Until the kernel offers one, the index is built once.
   */
  readonly generation?: RedactionGeneration;
  /** More sources of work (the board's cards, through `search.sources`): asked again on every use. */
  readonly sources?: () => readonly WorkSource[];
  readonly now: () => number;
  readonly warn: (message: string) => void;
  /** How long one search may take, in milliseconds (default {@link WORK_SEARCH_BUDGET_MS}). */
  readonly budgetMs?: number;
}

/** The work search: the service, its two routes and the `search_work` tool. Inert until a request or `warm()`. */
export function buildSearch(needs: SearchNeeds) {
  const redaction = workRedaction(needs.redaction, needs.generation ?? unchangingGeneration);
  const asks = asksSource(needs.asks);
  const service = new WorkSearchService({
    sources: () => [asks, ...(needs.sources?.() ?? [])],
    redaction,
    now: needs.now,
    warn: needs.warn,
    ...(needs.budgetMs === undefined ? {} : { budgetMs: needs.budgetMs }),
    // Both read an ask through Asks' own search, so the caller's visibility and projection decide what they may learn.
    resolveTopic: async (id, caller, deadline): Promise<TopicResolution> => {
      const found = await needs.asks.search?.(
        { q: id, named: id, state: 'all', limit: 1, ...(caller === undefined ? {} : { caller }) },
        { deadline },
      );
      // An agenda that could not answer (busy, late, no search at all) has not said the item is missing: the search is partial.
      if (found === undefined) return { kind: 'late' };
      const ask = found.hits.find(hit => hit.ask.id === id)?.ask;
      if (ask?.from !== undefined) return { kind: 'found', key: `${ask.from}/${id}` };
      // An ask no ferret raised (the owner's, a one-off request's: a topic, an agenda, or an old item used as a topic host) stands on no
      // board: it is named by its bare id.
      if (ask !== undefined) return { kind: 'found', key: id };
      return found.partial ? { kind: 'late' } : { kind: 'missing' };
    },
    readsAskWhole: async (id, title, ferret, deadline) => {
      const found = await needs.asks.search?.(
        { q: id, named: id, state: 'all', limit: 1, caller: ferret },
        { deadline },
      );
      return found?.hits.find(hit => hit.ask.id === id)?.ask.title === title;
    },
  });
  return {
    service,
    redaction,
    routes: { 'GET /v1/search': searchRoute(service), 'POST /v1/search/related': relatedRoute(service) },
    tools: { search_work: searchWorkTool(service) },
  } as const;
}
