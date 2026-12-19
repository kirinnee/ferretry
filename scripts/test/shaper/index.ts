export {
  CLEAN,
  IDLE_LINK,
  MIN_STALL_MS,
  PROFILE_A,
  PROFILE_B,
  SEGMENT_BYTES,
  schedule,
  segmentsOf,
  stallMs,
} from './link.ts';
export type { Departure, LinkProfile, LinkState } from './link.ts';
export { seededRandom, startShaper } from './tcp.ts';
export type { ByteCounters, Shaper, ShaperClock, ShaperOptions } from './tcp.ts';
