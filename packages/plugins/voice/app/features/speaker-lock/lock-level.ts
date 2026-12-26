/**
 * HOW STRICT "ONLY MY VOICE" IS (page side; the bars are the machine's, `daemon/lib/speaker/levels.ts`). One choice, kept in this
 * browser with the other voice settings, shown in two places that always agree: Settings › Voice mode and the small lock during a
 * call. The words are plain on purpose and carry no number: the figures behind the levels were replayed on recordings, never live,
 * so a number here would promise what was not measured.
 */
import type { SpeakerLevel } from '../../../contract/index.ts';

export interface LockLevelChoice {
  readonly level: SpeakerLevel;
  readonly label: string;
  readonly line: string;
}

export const LOCK_LEVELS: readonly LockLevelChoice[] = [
  {
    level: 'loose',
    label: 'Loose',
    line: 'Lets a little more through. Some of your words can still be dropped, most of all while a reply is read aloud.',
  },
  { level: 'normal', label: 'Normal', line: 'The usual balance.' },
  { level: 'strict', label: 'Strict', line: 'Keeps other voices out more often, and drops more of your own words.' },
];

/** The word for a level, as the lock shows it beside the icon. */
export const lockLevelLabel = (level: SpeakerLevel): string =>
  LOCK_LEVELS.find(choice => choice.level === level)?.label ?? 'Normal';

/** Said in the menu during a call: a change counts from the next sentence, never from the one being said. */
export const LEVEL_COUNTS_FROM = 'Counts from your next sentence.';

/**
 * What the start record says about the lock: `speaker`, and `speakerLevel` ONLY when the lock is on and the level is not `normal`
 * (a machine that does not know the key refuses the whole start record, so the usual call never carries it).
 */
export function speakerStart(picks: { readonly lockToMyVoice: boolean; readonly lockLevel: SpeakerLevel }): {
  readonly speaker: 'on' | 'off';
  readonly speakerLevel?: SpeakerLevel;
} {
  return picks.lockToMyVoice
    ? { speaker: 'on', ...(picks.lockLevel === 'normal' ? {} : { speakerLevel: picks.lockLevel }) }
    : { speaker: 'off' };
}
