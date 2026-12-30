/**
 * A GUEST'S WORDS, as the ferret, the queue, the send ledger and the chat hold them: one line that says whose they are, and every line of the
 * guest's own behind a mark. Written in this one place, when the message comes in, so it is never kept or typed without it.
 *
 *     [message from a guest, <device> — not from the owner]
 *     > <line>
 *     > <line>
 *
 * The line stands OUTSIDE the words. A guest who types this very line, "From the owner: …" or the end of a frame gets it through as words behind
 * the mark, whatever signs they end their lines with.
 */

/** The longest name of a device in the line. */
const MAX_DEVICE_NAME = 40;
/** Every sign some reader takes for the end of a line. */
const LINE_ENDS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;
/** Signs that are not seen: a name or a command never hides behind one. */
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;

/** The person's own word for the device, on one line and without the frame's own signs. */
const deviceName = (name: string): string => {
  const plain = name
    .split(LINE_ENDS)
    .join(' ')
    .replace(UNSEEN, '')
    .replace(/[[\]—]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return plain === '' ? 'a device' : [...plain].slice(0, MAX_DEVICE_NAME).join('').trim();
};

/** What the ferret reads of a guest's message. */
export const guestFrame = (device: string, words: string): string =>
  [
    `[message from a guest, ${deviceName(device)} — not from the owner]`,
    ...words.split(LINE_ENDS).map(line => `> ${line}`),
  ].join('\n');

/** The line, read back. A name never holds the frame's own signs, so nothing in it can end the line early. */
const HEAD = /^\[message from a guest, ([^\n\]—]+) — not from the owner\]\n/u;
/** One line of theirs; a harness may have cut the blank behind the mark of an empty one. */
const QUOTED = /^>(?: |$)/u;

/** A guest's message taken apart for the app: the device, their words without the mark, and what the daemon wrote under them (their files). */
export const parseGuestMessage = (
  text: string,
): { readonly device: string; readonly words: string; readonly under: string } | null => {
  const head = HEAD.exec(text);
  if (head === null) return null;
  const lines = text.slice(head[0].length).split('\n');
  const end = lines.findIndex(line => !QUOTED.test(line));
  const theirs = end === -1 ? lines : lines.slice(0, end);
  return {
    device: head[1] as string,
    words: theirs.map(line => line.replace(QUOTED, '')).join('\n'),
    under: end === -1 ? '' : lines.slice(end).join('\n'),
  };
};

/** Whether the words are a command to the agent (`/model`, `!ls`) and no message: a guest has none, however it is hidden. */
export const guestCommand = (words: string): boolean => /^\s*[/!\uFF0F\uFF01]/u.test(words.replace(UNSEEN, ''));

/** Who a guest's message is from, as data: never the owner, also for a build that knows no guests. */
export const guestAuthor = (
  device: string,
): { readonly kind: 'ferretry'; readonly feature: 'Guest'; readonly name: string } => ({
  kind: 'ferretry',
  feature: 'Guest',
  name: deviceName(device),
});
