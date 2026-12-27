/** What a person can ask of the reply's speed by saying it, and nothing else in that turn. */
export type SpeedStep = 'faster' | 'slower' | 'normal';

/** The outcome codes of a turn that was only such a wish: it is no message, the page changes the speed. */
export const SPEED_CODES: Readonly<Record<SpeedStep, string>> = {
  faster: 'speed_faster',
  slower: 'speed_slower',
  normal: 'speed_normal',
};

const POLITE = '(?:(?:please|can you|could you|uh|um|okay|ok) )*';
const VERB = '(?:speak|talk|read) ';
const HOW_MUCH = '(?:a (?:bit|little) |much |even )?';
const TOLD = new RegExp(`^${POLITE}${VERB}${HOW_MUCH}(faster|slower)(?: please)?$`, 'u');
const BARE = new RegExp(`^${POLITE}${HOW_MUCH}(faster|slower)(?: please)?$`, 'u');
const NORMAL = new RegExp(`^${POLITE}(?:${VERB})?(?:at |back to )?normal speed(?: please)?$`, 'u');

/**
 * The wish when the WHOLE turn is one ("Can you speak a bit slower?", "Normal speed"), else `undefined`: "make the build faster" is a
 * message for the ferret and is sent. A bare "Faster." is a wish only when it was said `over` the reply: after it, it may be the answer to
 * what the ferret asked.
 */
export function speedAsked(text: string, over: boolean): SpeedStep | undefined {
  const words = text
    .toLowerCase()
    .replace(/[^a-z ]+/gu, ' ')
    .trim()
    .replace(/ +/gu, ' ');
  if (NORMAL.test(words)) return 'normal';
  const step = (TOLD.exec(words) ?? (over ? BARE.exec(words) : null))?.[1];
  return step === 'faster' || step === 'slower' ? step : undefined;
}
