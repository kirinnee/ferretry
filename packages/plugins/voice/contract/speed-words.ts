/** What a person can ask of the reply's speed by saying it, and nothing else in that turn. */
export type SpeedStep = 'faster' | 'slower' | 'normal';

/** The outcome codes of a turn that was only such a wish: it is no message, the page changes the speed. */
export const SPEED_CODES: Readonly<Record<SpeedStep, string>> = {
  faster: 'speed_faster',
  slower: 'speed_slower',
  normal: 'speed_normal',
};

const POLITE = '(?:(?:please|can you|could you|uh|um|okay|ok) )*';
const VERB = '(?:(?:speak|talk|read|go) )?';
const STEP = new RegExp(`^${POLITE}${VERB}(?:a (?:bit|little) |much |even )?(faster|slower)(?: please)?$`, 'u');
const NORMAL = new RegExp(`^${POLITE}${VERB}(?:at |back to )?normal speed(?: please)?$`, 'u');

/**
 * The wish when the WHOLE turn is one ("Faster.", "Can you speak a bit slower?", "Normal speed"), else `undefined`: "make the build
 * faster" is a message for the ferret and is sent.
 */
export function speedAsked(text: string): SpeedStep | undefined {
  const words = text
    .toLowerCase()
    .replace(/[^a-z ]+/gu, ' ')
    .trim()
    .replace(/ +/gu, ' ');
  if (NORMAL.test(words)) return 'normal';
  const step = STEP.exec(words)?.[1];
  return step === 'faster' || step === 'slower' ? step : undefined;
}
