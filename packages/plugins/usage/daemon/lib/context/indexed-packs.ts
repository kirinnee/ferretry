import { type AnalyticsIndexStore, isAsideSignature } from '../analytics/store.ts';
import { endedPacks, type IndexedSession, type PackFigures } from './median-pack.ts';

/**
 * The comparison's source: the analytics index's ended ferrets as {@link IndexedSession}s, read again only when the index
 * changed (its row count or its newest write), so opening the Context view never scans the index for nothing.
 */
export function indexedPacks(
  store: Pick<AnalyticsIndexStore, 'rows' | 'status'>,
): (ferret: string) => readonly PackFigures[] {
  let key = '';
  let sessions: readonly IndexedSession[] = [];
  return exclude => {
    const status = store.status();
    const now = `${String(status.sessions)}:${status.lastIngestedAt ?? ''}`;
    if (now !== key) {
      sessions = store
        .rows()
        .filter(row => !isAsideSignature(row.signature))
        .map(({ raw, finishedAt }) => ({
          id: raw.id,
          parent: raw.parent,
          finishedAt,
          inputTokens: raw.inputTokens,
          cachedInputTokens: raw.cachedInputTokens,
          cacheWriteInputTokens: raw.cacheWriteInputTokens,
          turns: raw.turns,
          costUsdMicros: raw.equivalentApiCostUsdMicros,
        }));
      key = now;
    }
    return endedPacks(sessions, exclude);
  };
}
