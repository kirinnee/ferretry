import { readFileSync } from 'node:fs';
import type { McpRegistryCachedRow } from '../../contract/index.ts';
import type { CacheMeta, CacheStore } from '../../daemon/lib/rows.ts';
import type { McpRegistryListDeps } from '../../daemon/lib/list.ts';
import { RowStore } from '../../daemon/lib/rows.ts';

export const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

export const NOW = Date.parse('2026-12-20T10:00:00Z');
export const HOUR = 60 * 60_000;

/** One server as the registry writes it. */
export const server = (name: string, version = '1.0.0', status = 'active', description = `About ${name}`) => ({
  server: { name, description, version },
  _meta: { 'io.modelcontextprotocol.registry/official': { status, isLatest: true } },
});

export const answer = (servers: readonly unknown[], nextCursor?: string): Response =>
  Response.json({ servers, metadata: { count: servers.length, ...(nextCursor === undefined ? {} : { nextCursor }) } });

/** The kept rows as a test plans or reads them: a meta and every row. */
export interface Kept extends CacheMeta {
  readonly rows: readonly McpRegistryCachedRow[];
}

export interface Harness {
  readonly deps: McpRegistryListDeps;
  readonly urls: string[];
  readonly sleeps: number[];
  /** Every save, as the rows it held. */
  readonly saved: Kept[];
  clock: { now: number };
  added: boolean;
  /** The answers to give, in order; a function may inspect the URL. */
  replies: Array<Response | Error | ((url: URL) => Response | Promise<Response>)>;
  /** What the cache holds before the list loads it, and after the last save. */
  cache: Kept | undefined;
  failSave: boolean;
  failLoad: boolean;
  cleared: number;
  /** Asked before each save's writes: a test may end the read here. */
  beforeWrite: (() => void) | undefined;
}

const rowsOf = (store: RowStore): McpRegistryCachedRow[] => store.parts.flatMap(part => part.rows);

export function harness(): Harness {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const saved: Kept[] = [];
  const state: Harness = {
    urls,
    sleeps,
    saved,
    clock: { now: NOW },
    added: true,
    replies: [],
    cache: undefined,
    failSave: false,
    failLoad: false,
    cleared: 0,
    beforeWrite: undefined,
    deps: {
      request: async (url: string) => {
        urls.push(url);
        const next = state.replies.shift();
        if (next === undefined) throw new Error('no reply planned');
        if (next instanceof Error) throw next;
        return typeof next === 'function' ? await next(new URL(url)) : next;
      },
      now: () => state.clock.now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      cache: {
        load: async () => {
          if (state.failLoad) throw new Error('unreadable');
          const kept = state.cache;
          if (kept === undefined) return undefined;
          const parts: { file: string; rows: McpRegistryCachedRow[] }[] = [];
          for (let at = 0; at < kept.rows.length; at += 1000)
            parts.push({
              file: `p${String(at / 1000)}-1`,
              rows: kept.rows.slice(at, at + 1000).map(row => [...row] as McpRegistryCachedRow),
            });
          return {
            meta: { since: kept.since, fullAt: kept.fullAt, checkedAt: kept.checkedAt },
            store: RowStore.restored(parts),
          };
        },
        save: async (store, meta, live) => {
          live();
          state.beforeWrite?.();
          live();
          if (state.failSave) throw new Error('disk full');
          const kept = { ...meta, rows: rowsOf(store) };
          saved.push(kept);
          state.cache = kept;
        },
        clear: async () => {
          state.cleared += 1;
          state.cache = undefined;
        },
      } satisfies CacheStore,
      added: () => state.added,
      userAgent: 'fyd (test)',
    },
  };
  return state;
}
