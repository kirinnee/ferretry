import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { OwedReply } from '../../../contract/port.ts';

/**
 * WHOM A FERRET MAY STILL OWE A WORD, out of the letters it got and the log of what it sent.
 *
 * Nothing in Ferretry says "this answers that", so this can name too much AND too little: a later word about something else closes an older letter, and a
 * letter that wanted no answer stays. So it says how many letters came since the last word, and shows the oldest; and a blocker or a question that came
 * only minutes before the last word stays too, marked, for that word may have crossed it.
 */

/** A letter this short a time before the last word may not be what that word answers. */
export const CROSSED_WITHIN_MS = 10 * 60_000;
/** How much of a letter's words one line shows. */
const WORDS_SHOWN = 90;

interface Letter {
  readonly from: string;
  readonly name?: string;
  readonly kind: OwedReply['oldest']['kind'];
  readonly at: string;
  readonly words: string;
}

/** What owes an answer: a letter of a ferret that is no `fyi` and was not taken back. */
const letterOf = (message: QueuedMessage): Letter | undefined => {
  const { from, label, state } = message;
  if (message.sender !== 'agent' || from === undefined || state === 'cancelled') return undefined;
  const asks = message.replyExpected === true;
  if (!asks && label === 'fyi') return undefined;
  const name = message.fromName ?? message.by?.name;
  return {
    from,
    ...(name === undefined ? {} : { name }),
    kind: asks ? 'question' : label === 'blocker' ? 'blocker' : 'action',
    at: message.enqueuedAt,
    words: [...message.text.slice(0, WORDS_SHOWN * 2)].slice(0, WORDS_SHOWN).join(''),
  };
};

/** Reads what was sent a line at a time, so a long log never holds up the daemon; then the letters are held against it. */
export class OwedFold {
  readonly #lastWord = new Map<string, string>();

  /** One line of the log of what the ferret sent; the instant it was sent, when the line is one. */
  sent(raw: unknown): string | undefined {
    const { to, at } = (raw ?? {}) as { readonly to?: unknown; readonly at?: unknown };
    if (typeof to !== 'string' || typeof at !== 'string') return undefined;
    const before = this.#lastWord.get(to);
    if (before === undefined || before < at) this.#lastWord.set(to, at);
    return at;
  }

  /**
   * `done`: per sender, up to when the ferret itself said that nothing is owed any more. `since`: what was sent before it was not read, so a letter from
   * before it may be answered long ago and is left out.
   */
  owed(
    messages: readonly QueuedMessage[],
    done: Readonly<Record<string, string>> = {},
    since = '',
  ): readonly OwedReply[] {
    const bySender = new Map<string, Letter[]>();
    for (const message of messages) {
      const letter = letterOf(message);
      if (letter === undefined || letter.at < since || letter.at <= (done[letter.from] ?? '')) continue;
      const held = bySender.get(letter.from);
      if (held === undefined) bySender.set(letter.from, [letter]);
      else held.push(letter);
    }
    return [...bySender]
      .flatMap(([from, letters]): readonly OwedReply[] => {
        const last = this.#lastWord.get(from);
        const later = letters.filter(({ at }) => last === undefined || at > last);
        const crossed =
          last === undefined
            ? []
            : letters.filter(
                ({ at, kind }) =>
                  kind !== 'action' && at <= last && Date.parse(last) - Date.parse(at) < CROSSED_WITHIN_MS,
              );
        const open = [...crossed, ...later].toSorted((one, other) => one.at.localeCompare(other.at));
        const oldest = open[0];
        if (oldest === undefined) return [];
        const name = letters.at(-1)?.name;
        return [
          {
            from,
            ...(name === undefined ? {} : { name }),
            letters: open.length,
            oldest: { kind: oldest.kind, at: oldest.at, words: oldest.words },
            newestAt: (open.at(-1) as Letter).at,
            ...(crossed.length > 0 && last !== undefined ? { wroteAt: last } : {}),
          },
        ];
      })
      .toSorted((one, other) => one.oldest.at.localeCompare(other.oldest.at));
  }
}
