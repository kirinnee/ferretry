import type { CacheMissReason } from '../../../contract/index.ts';

/** How long the prompt cache lives after a call that wrote it: 5 minutes, or an hour for an hour-long write. */
export const CACHE_TTL_MS = { short: 5 * 60_000, long: 60 * 60_000 } as const;

/** A call is a miss when more than this share of its billed input was written (or, with no write figure, was not read). */
const MISS_SHARE = 0.5;

/** The figures of one model request the miss rules read. */
export interface MissCall {
  readonly harness?: string | undefined;
  readonly cachePolicy?: 'read-only' | 'write-ttl' | undefined;
  readonly at: number;
  readonly model: string | undefined;
  /** Billed input: uncached + cache reads + cache writes. */
  readonly billed: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  /** Whether the harness states cache writes at all (Claude does; Codex states reads only). */
  readonly writeKnown: boolean;
}

/** What happened between the previous call and this one. */
export interface MissBetween {
  readonly compaction: boolean;
  readonly settingsChanged: boolean;
}

export interface CacheMiss {
  readonly reason: CacheMissReason;
  readonly detail: string;
}

/** `6m 40s`, `45s`, `1h 5m`: a gap in words. */
export function durationWords(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}

const isMiss = (call: MissCall): boolean =>
  call.billed > 0 &&
  (call.cachePolicy !== 'read-only' && call.writeKnown
    ? call.cacheWrite / call.billed > MISS_SHARE
    : call.cacheRead / call.billed < MISS_SHARE);

/**
 * WHY A CALL MISSED THE CACHE, by rules and never by guess. A call missed when most of its input was written (or, where
 * the harness states no writes, was not read). The cause is the FIRST of these that holds, in order:
 * the ferret's first call · the model changed · a compaction came between · the gap since the previous call was longer
 * than the cache lives (5 minutes, or 1 hour after an hour-long write) · a settings record changed model, effort or tier
 * between · otherwise `unknown`, and it says so.
 */
export function classifyMiss(call: MissCall, prev: MissCall | undefined, between: MissBetween): CacheMiss | null {
  if (!isMiss(call)) return null;
  if (prev === undefined)
    return call.cachePolicy === 'read-only'
      ? { reason: 'unknown', detail: 'The harness reports cache reads, but no cause for this cache miss.' }
      : { reason: 'first-call', detail: 'The first call: nothing was cached yet.' };
  if (prev.model !== undefined && call.model !== undefined && prev.model !== call.model)
    return {
      reason: 'model-switch',
      detail: `The model changed from ${prev.model} to ${call.model}; caches are per model.`,
    };
  // Codex reports cache reads, not a retention guarantee or why a prefix missed. Claude's TTL and write rules
  // cannot explain it, even when a rollout happens to include cache_write_input_tokens: 0.
  if (call.cachePolicy === 'read-only')
    return { reason: 'unknown', detail: 'The harness reports cache reads, but no cause for this cache miss.' };
  if (between.compaction)
    return {
      reason: 'compaction',
      detail: 'A compaction came just before: the context was rewritten, so its prefix is new.',
    };
  const gap = call.at - prev.at;
  const ttl = prev.cacheWrite1h > 0 ? CACHE_TTL_MS.long : CACHE_TTL_MS.short;
  if (gap > ttl)
    return {
      reason: 'ttl-gap',
      detail: `${durationWords(gap)} passed since the previous call, longer than the ${ttl === CACHE_TTL_MS.long ? '1 hour' : '5 minutes'} the cache lives.`,
    };
  if (between.settingsChanged)
    return { reason: 'settings-change', detail: 'The model, effort or tier setting changed between the two calls.' };
  return {
    reason: 'unknown',
    detail: 'No rule explains this miss: same model, no compaction, no long gap, no settings change.',
  };
}
