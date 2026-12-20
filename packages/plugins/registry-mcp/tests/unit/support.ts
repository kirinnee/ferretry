import { readFileSync } from 'node:fs';
import type { McpRegistryCache } from '../../contract/index.ts';
import { type McpRegistryListDeps } from '../../daemon/lib/list.ts';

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

export interface Harness {
  readonly deps: McpRegistryListDeps;
  readonly urls: string[];
  readonly sleeps: number[];
  readonly saved: McpRegistryCache[];
  clock: { now: number };
  added: boolean;
  /** The answers to give, in order; a function may inspect the URL. */
  replies: Array<Response | Error | ((url: URL) => Response)>;
  cache: McpRegistryCache | undefined;
  failSave: boolean;
  failLoad: boolean;
}

export function harness(): Harness {
  const urls: string[] = [];
  const sleeps: number[] = [];
  const saved: McpRegistryCache[] = [];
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
    deps: {
      request: async (url: string) => {
        urls.push(url);
        const next = state.replies.shift();
        if (next === undefined) throw new Error('no reply planned');
        if (next instanceof Error) throw next;
        return typeof next === 'function' ? next(new URL(url)) : next;
      },
      now: () => state.clock.now,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      load: async () => {
        if (state.failLoad) throw new Error('unreadable');
        return state.cache;
      },
      save: async (cache: McpRegistryCache) => {
        if (state.failSave) throw new Error('disk full');
        saved.push(cache);
        state.cache = cache;
      },
      added: () => state.added,
      userAgent: 'fyd (test)',
    },
  };
  return state;
}
