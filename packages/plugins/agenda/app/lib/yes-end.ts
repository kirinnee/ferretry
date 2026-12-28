/** What stands under an answer whose yes lasts from the press ("For 1 hour", "For today"): its end, on the clock of the device that reads it. */
import { type ViewerClock, viewerHour, viewerZoneName } from '@ferretry/app';
import { answerEnd, GH_FOR_TODAY } from '@ferretry/core-asks/contract/v2';

const dayOf = (at: number, clock: ViewerClock): string =>
  new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeZone: viewerZoneName(clock) }).format(at);

/**
 * The words of one answer, as of `now`. The end of "today" is the midnight of the ferret's computer, wherever the reader is: at the reader's own
 * midnight it is just that, else it is told as the reader's hour, with "tomorrow" where that is another day for them. Only told: a device moves no end.
 */
export function yesWords(
  question: Parameters<typeof answerEnd>[0],
  { label, description }: { readonly label: string; readonly description?: string | undefined },
  now: number,
  clock: ViewerClock = {},
): string | undefined {
  const end = answerEnd(question, label, now);
  if (end === undefined) return description;
  const hour = viewerHour(end, clock);
  if (label !== GH_FOR_TODAY) return [`Until ${hour}.`, description].filter(Boolean).join(' ');
  if (dayOf(end - 1, clock) !== dayOf(end, clock)) return 'The same, until midnight.';
  return `The same, until ${hour}${dayOf(end, clock) === dayOf(now, clock) ? '' : ' tomorrow'}, midnight on its computer.`;
}
