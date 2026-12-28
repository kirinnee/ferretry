import type { SessionFileIndexEntry } from '@ferretry/core-ferrets/contract';
import { ProjectFolderRefused } from './build.ts';
import { type CachedStatus, IndexCacheBusy, type ProjectIndexCache } from './cache.ts';
import { listable } from './listing.ts';
import { searchFiles } from './search.ts';
import { type ListsAnswer, type ListsAsk, MAX_NAME_BYTES, MAX_NAMES_SENT } from './wire.ts';

/** Who answers the questions about a project's files: the list program beside the daemon, or the daemon's own small list. */
export type AskLists = (ask: ListsAsk) => Promise<ListsAnswer>;

/** The first names, up to the number and the bytes one answer may carry. */
function sendable(files: readonly SessionFileIndexEntry[]): string[] {
  const paths: string[] = [];
  let bytes = 0;
  for (const { path } of files.slice(0, MAX_NAMES_SENT)) {
    bytes += Buffer.byteLength(path);
    if (bytes > MAX_NAME_BYTES) break;
    paths.push(path);
  }
  return paths;
}

/**
 * Answers from the lists held in this process. The one asking says how often a place is known to have changed and which lists
 * it no longer wants, so it never has to start a process only to tell it that something changed.
 */
export function heldLists(cache: ProjectIndexCache): AskLists {
  const seen = new Map<string, number>();
  const answered = (held: CachedStatus, ask: ListsAsk): ListsAnswer => {
    const { index, rebuilding } = held;
    if (index === undefined) return { kind: 'held', rebuilding, paths: [], total: 0 };
    const found =
      ask.act === 'read'
        ? searchFiles(listable(index.files, ask.showHidden, index.base), ask.query, MAX_NAMES_SENT)
        : { files: [], total: 0 };
    return { kind: 'held', rebuilding, summary: index.summary, paths: sendable(found.files), total: found.total };
  };
  return async ask => {
    for (const key of ask.forget) {
      seen.delete(key);
      cache.evict(key);
    }
    if (seen.has(ask.key) && seen.get(ask.key) !== ask.changes) cache.invalidate(ask.key);
    seen.set(ask.key, ask.changes);
    try {
      if (ask.act === 'status') return answered(cache.status(ask.key, ask.path), ask);
      if (ask.act === 'rescan') return answered(cache.rescan(ask.key, ask.path), ask);
      return answered(await cache.read(ask.key, ask.path), ask);
    } catch (error) {
      if (error instanceof ProjectFolderRefused) return { kind: 'refused', reason: error.reason };
      if (error instanceof IndexCacheBusy) return { kind: 'busy' };
      throw error;
    }
  };
}
