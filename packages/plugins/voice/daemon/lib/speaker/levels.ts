import type { SpeakerLevel } from '../../../contract/index.ts';
import { SpeakerLock } from './lock.ts';
import { SPEAKER_THRESHOLDS, type SpeakerThresholds } from './thresholds.ts';

/**
 * HOW STRICT THE LOCK IS: three sets of bars, `normal` being {@link SPEAKER_THRESHOLDS} itself and the other two moving only the
 * three bars below. The values were MEASURED, REPLAYED on the recordings of PR 3697 (never live, nothing invented here, nothing tuned):
 *
 *   level  | changed against normal                                                | own words lost | other voices let in
 *   normal | nothing                                                               | 6 of 245       | 12 of 112
 *   loose  | stageTwoLongScore .47 to .46                                          | 4 of 245       | 15 of 112
 *   strict | otherScore .30 to .36, stageTwoMidScore .40 to .48, stageTwoLongScore .47 to .51 | 8 of 245 | 6 of 112
 *
 * A level must have every bar at or under `normal` (loose) or at or over it (strict), so it never refuses words `normal` takes (or
 * the other way round); a test holds that. The bars read directly (`bareStopScore`, `loneScore`, `stageTwoMaxSeconds`) are the same
 * in all three levels.
 */
export type LevelBars = Pick<SpeakerThresholds, 'otherScore' | 'stageTwoMidScore' | 'stageTwoLongScore'>;

const LEVELS: Readonly<Record<Exclude<SpeakerLevel, 'normal'>, Partial<LevelBars>>> = {
  loose: { stageTwoLongScore: 0.46 },
  strict: { otherScore: 0.36, stageTwoMidScore: 0.48, stageTwoLongScore: 0.51 },
};

/**
 * THROWAWAY (the row R measurement; never merged): with `FY_SPEAKER_ROW_R=1` the `loose` level is row R, ONE fixed set of bars measured
 * once against `normal` and then thrown away. Every bar not named here stays `normal`'s (`bareStopScore` included).
 */
const ROW_R: Partial<SpeakerThresholds> = {
  meScore: 0.36,
  otherScore: 0.26,
  loneScore: 0.3,
  shortStrongScore: 0.4,
  stageTwoMidScore: 0.35,
  stageTwoLongScore: 0.42,
};

/** The bars of a level (`normal` when none is named). */
export function barsOf(level: SpeakerLevel = 'normal'): SpeakerThresholds {
  if (level === 'normal') return SPEAKER_THRESHOLDS;
  if (level === 'loose' && process.env.FY_SPEAKER_ROW_R === '1') return { ...SPEAKER_THRESHOLDS, ...ROW_R };
  return { ...SPEAKER_THRESHOLDS, ...LEVELS[level] };
}

/**
 * The lock a stream judges with: the one kept from the session's last stream (the voiceprint), or a new one, at the level of THIS
 * stream's start, never the level it was kept at.
 */
export function lockAt(kept: SpeakerLock | undefined, level: SpeakerLevel | undefined): SpeakerLock {
  const lock = kept ?? new SpeakerLock();
  lock.t = barsOf(level);
  return lock;
}
