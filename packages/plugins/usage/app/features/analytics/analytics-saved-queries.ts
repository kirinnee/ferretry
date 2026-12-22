/** The queries a reader saved on the Query page: one browser's convenience, so a denied or corrupt storage reads as an empty list. */
import { localKey } from '@ferretry/app';

export const SAVED_QUERIES_KEY = localKey('usage', 'saved-queries');
export const MAX_SAVED_QUERIES = 50;
const MAX_NAME_CHARS = 80;

export interface SavedAnalyticsQuery {
  readonly id: string;
  readonly name: string;
  readonly query: string;
}

export interface SavedQueriesStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const browserSavedQueriesStorage = (): SavedQueriesStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: SavedQueriesStorage }).localStorage;
    return typeof candidate?.getItem === 'function' && typeof candidate.setItem === 'function' ? candidate : undefined;
  } catch {
    return undefined;
  }
};

const isSaved = (value: unknown): value is SavedAnalyticsQuery => {
  const { id, name, query } = (value ?? {}) as Record<string, unknown>;
  return (
    typeof id === 'string' && id !== '' && [name, query].every(text => typeof text === 'string' && text.trim() !== '')
  );
};

/** A stale, hand-edited or unreadable value is an empty list, never a crash. */
export const parseSavedQueries = (raw: string | null | undefined): readonly SavedAnalyticsQuery[] => {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.filter(isSaved).slice(0, MAX_SAVED_QUERIES) : [];
  } catch {
    return [];
  }
};

export const loadSavedQueries = (storage: SavedQueriesStorage | undefined): readonly SavedAnalyticsQuery[] => {
  try {
    return parseSavedQueries(storage?.getItem(SAVED_QUERIES_KEY));
  } catch {
    return [];
  }
};

/** Whether the list reached storage; the in-memory list still applies when it did not. */
export const persistSavedQueries = (
  storage: SavedQueriesStorage | undefined,
  queries: readonly SavedAnalyticsQuery[],
): boolean => {
  try {
    storage?.setItem(SAVED_QUERIES_KEY, JSON.stringify(queries));
    return storage !== undefined;
  } catch {
    return false;
  }
};

/** Adds one, or replaces the one with the same name (case-insensitive): a name is one query. */
export const addSavedQuery = (
  queries: readonly SavedAnalyticsQuery[],
  name: string,
  query: string,
  makeId: () => string,
): readonly SavedAnalyticsQuery[] => {
  const cleanName = name.trim().slice(0, MAX_NAME_CHARS);
  const cleanQuery = query.trim();
  if (cleanName === '' || cleanQuery === '') return queries;
  const existing = queries.find(item => item.name.toLowerCase() === cleanName.toLowerCase());
  const entry = { id: existing?.id ?? makeId(), name: cleanName, query: cleanQuery };
  return (existing ? queries.map(item => (item === existing ? entry : item)) : [...queries, entry]).slice(
    -MAX_SAVED_QUERIES,
  );
};

export const removeSavedQuery = (queries: readonly SavedAnalyticsQuery[], id: string): readonly SavedAnalyticsQuery[] =>
  queries.filter(item => item.id !== id);
