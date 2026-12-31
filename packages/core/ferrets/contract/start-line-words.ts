/**
 * THE WORDS OF THE START LINE, in the one file the daemon, `fy` and the app all read. They speak ABOUT the ferret that waits
 * ("2 ahead of it", "it is next"), never to the reader: the reader is its lead, and a person who reads "ahead of you" takes it
 * for himself.
 */

/** The last words of every line a waiting start shows: nobody has to do anything for it. */
export const STARTS_BY_ITSELF = 'starts by itself';

/**
 * The short form every list shows: `waits for memory, 2 ahead of it, starts by itself`. `waitsFor` is what it waits for in a
 * person's words (`memory`, `disk space`); `ahead` is how many wait before it (0: it is next).
 */
export function lineSentence(waitsFor: string, ahead: number): string {
  const place = ahead <= 0 ? 'it is next' : `${String(ahead)} ahead of it`;
  return `waits for ${waitsFor}, ${place}, ${STARTS_BY_ITSELF}`;
}

/**
 * The place in the line that a ferret's wait says, `2 ahead of it` or `it is next`; `undefined` when the words are not those of the
 * line. Only the line writes words that end so.
 */
export function waitsInLine(condition: string | undefined): string | undefined {
  const tail = `, ${STARTS_BY_ITSELF}`;
  if (condition?.endsWith(tail) !== true) return undefined;
  const head = condition.slice(0, -tail.length);
  return head.slice(head.lastIndexOf(', ') + 2);
}

/**
 * What `fy new` says of a start that waits, made from the short form a list shows:
 * `nova waits for memory, 2 ahead of it. It starts by itself, and you are told when it does.`
 * `told` is whether the one who reads it IS told: only a start that has a lead is (the line tells its lead). A form that does
 * not end with the short form's last words is said as it is.
 */
export function queuedSentence(name: string, condition: string, told: boolean): string {
  const tail = `, ${STARTS_BY_ITSELF}`;
  if (!condition.endsWith(tail) || condition.length === tail.length) return `${name}: ${condition}.`;
  const head = condition.slice(0, -tail.length);
  return `${name} ${head}. It ${STARTS_BY_ITSELF}${told ? ', and you are told when it does' : ''}.`;
}
