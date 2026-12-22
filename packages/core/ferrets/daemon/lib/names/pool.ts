import callsignText from './callsigns.txt' with { type: 'text' };

/**
 * Human callsigns derived from the US Social Security Administration national
 * baby-names dataset (1880-2023), a United States government work.
 *
 * The names are DATA, one per line in `callsigns.txt` (sorted, ASCII-only, filtered before
 * export), compiled into the daemon by the text import above. The list stays private to this
 * module so callers cannot mutate the shared candidate set.
 */
const SOURCE_CALLSIGN_POOL: readonly string[] = callsignText.split('\n').filter(callsign => callsign !== '');

const EXCLUDED_CALLSIGNS: readonly string[] = Object.freeze([
  'baby',
  'babyboy',
  'babygirl',
  'daemon',
  'female',
  'male',
  'unknown',
]);

export const DEFAULT_CALLSIGN_POOL: readonly string[] = Object.freeze(
  SOURCE_CALLSIGN_POOL.filter(callsign => !EXCLUDED_CALLSIGNS.includes(callsign)),
);
