/** The words the deck puts on screen, in one place so a rename is one edit. */

/** Left. */
const SKIP = 'Skip';
export const SKIP_STAMP = `${SKIP}: stays open`;
/** Right, where Later cannot be. */
export const ONLY_SKIP = 'Only Skip here';
/** A swipe whose card was rewritten while the finger was down. */
export const CHANGED = 'This changed. Look again.';

/** "Later: tomorrow 9 AM": the time the usual Later comes back, on the device's own clock (day, then hour; minutes only when there are some). */
export const laterStamp = (at: Date, now: Date): string => {
  const days = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  const time = at.toLocaleTimeString('en-US', {
    hour: 'numeric',
    ...(at.getMinutes() === 0 ? {} : { minute: '2-digit' as const }),
  });
  const day =
    days <= 0
      ? 'today'
      : days === 1
        ? 'tomorrow'
        : at.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
  return `Later: ${day} ${time}`;
};

/** What a side of the finger does on one card. */
export type DeckSide = 'skip' | 'later' | 'nothing';
