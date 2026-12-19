import { MAX_COUNT } from '../../contract/index.ts';

/**
 * A token count or context size as the transcript keeps it: a whole number from 0 to {@link MAX_COUNT}. An agent picks these
 * numbers, so what it sent is bounded here and never stored verbatim (a NaN, an infinity or a huge value reads as the nearest bound).
 */
export const counted = (value: number): number =>
  Number.isNaN(value) ? 0 : Math.min(Math.max(0, Math.floor(value)), MAX_COUNT);
