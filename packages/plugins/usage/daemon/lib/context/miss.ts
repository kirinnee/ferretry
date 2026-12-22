import type { CacheMissReason } from '../../../contract/index.ts';

/** The figures of one model request the miss rules read. */
export interface MissCall {
  readonly cachePolicy?: 'read-only' | 'write-ttl' | undefined;
  readonly at: number;
  readonly model: string | undefined;
  /** Uncached input + cache reads + cache writes. */
  readonly billed: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  /** Whether the harness states cache writes at all (Claude does; Codex states reads only). */
  readonly writeKnown: boolean;
}

export interface MissBetween {
  readonly compaction: boolean;
  readonly settingsChanged: boolean;
}

const MINUTE = 60_000;

/** `6m 40s`, `45s`, `1h 5m`. */
function words(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${String(minutes)}m ${String(seconds % 60)}s`
    : `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}

const NO_CAUSE = 'The harness reports cache reads, but no cause for this cache miss.';

/**
 * Why a call missed the cache (most of its input was written, or where writes are not stated, not read), by the FIRST rule
 * that holds: first call, model change, compaction, a gap past the cache's life, a settings change, else `unknown` and it says so.
 */
export function classifyMiss(
  call: MissCall,
  prev: MissCall | undefined,
  between: MissBetween,
): { reason: CacheMissReason; detail: string } | null {
  const missed =
    call.billed > 0 &&
    (call.cachePolicy !== 'read-only' && call.writeKnown
      ? call.cacheWrite / call.billed > 0.5
      : call.cacheRead / call.billed < 0.5);
  if (!missed) return null;
  if (prev === undefined)
    return call.cachePolicy === 'read-only'
      ? { reason: 'unknown', detail: NO_CAUSE }
      : { reason: 'first-call', detail: 'The first call: nothing was cached yet.' };
  if (prev.model !== undefined && call.model !== undefined && prev.model !== call.model)
    return {
      reason: 'model-switch',
      detail: `The model changed from ${prev.model} to ${call.model}; caches are per model.`,
    };
  // Codex states no retention guarantee, so the TTL and write rules cannot explain its misses.
  if (call.cachePolicy === 'read-only') return { reason: 'unknown', detail: NO_CAUSE };
  if (between.compaction)
    return {
      reason: 'compaction',
      detail: 'A compaction came just before: the context was rewritten, so its prefix is new.',
    };
  const gap = call.at - prev.at;
  const long = prev.cacheWrite1h > 0;
  if (gap > (long ? 60 : 5) * MINUTE)
    return {
      reason: 'ttl-gap',
      detail: `${words(gap)} passed since the previous call, longer than the ${long ? '1 hour' : '5 minutes'} the cache lives.`,
    };
  if (between.settingsChanged)
    return { reason: 'settings-change', detail: 'The model, effort or tier setting changed between the two calls.' };
  return {
    reason: 'unknown',
    detail: 'No rule explains this miss: same model, no compaction, no long gap, no settings change.',
  };
}
