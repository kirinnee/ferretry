import type { OwedReply } from '../../../contract/port.ts';

/**
 * WHOM A FERRET MAY STILL OWE A WORD, from its own two logs: what was queued for it and what it sent.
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
  readonly id: string;
  readonly from: string;
  readonly name?: string;
  readonly kind: OwedReply['oldest']['kind'];
  readonly at: string;
  readonly words: string;
}

interface QueueLine {
  readonly kind?: unknown;
  readonly at?: unknown;
  readonly id?: unknown;
  readonly state?: unknown;
  readonly message?: {
    readonly id?: unknown;
    readonly sender?: unknown;
    readonly from?: unknown;
    readonly fromName?: unknown;
    readonly by?: { readonly name?: unknown };
    readonly label?: unknown;
    readonly replyExpected?: unknown;
    readonly text?: unknown;
  };
}

const word = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** What owes an answer: a letter of a ferret that is no `fyi`. */
const letterOf = (line: QueueLine): Letter | undefined => {
  const { message } = line;
  if (line.kind !== 'enqueued' || message?.sender !== 'agent') return undefined;
  const [id, from, at] = [word(message.id), word(message.from), word(line.at)];
  if (id === undefined || from === undefined || at === undefined) return undefined;
  const asks = message.replyExpected === true;
  if (!asks && message.label === 'fyi') return undefined;
  const name = word(message.fromName) ?? word(message.by?.name);
  return {
    id,
    from,
    ...(name === undefined ? {} : { name }),
    kind: asks ? 'question' : message.label === 'blocker' ? 'blocker' : 'action',
    at,
    words: [...(word(message.text) ?? '')].slice(0, WORDS_SHOWN).join(''),
  };
};

/** Reads both logs a few lines at a time, so a long one never holds up the daemon. */
export class OwedFold {
  readonly #letters = new Map<string, Letter>();
  readonly #lastWord = new Map<string, string>();

  /** `done`: per sender, up to when the ferret itself said that nothing is owed any more. */
  constructor(private readonly done: Readonly<Record<string, string>> = {}) {}

  queued(raw: unknown): void {
    const line = (raw ?? {}) as QueueLine;
    const letter = letterOf(line);
    if (letter !== undefined) this.#letters.set(letter.id, letter);
    // Taken back by its sender: it never came.
    else if (line.kind === 'moved' && line.state === 'cancelled' && typeof line.id === 'string')
      this.#letters.delete(line.id);
  }

  sent(raw: unknown): void {
    const { to, at } = (raw ?? {}) as { readonly to?: unknown; readonly at?: unknown };
    if (typeof to !== 'string' || typeof at !== 'string') return;
    const before = this.#lastWord.get(to);
    if (before === undefined || before < at) this.#lastWord.set(to, at);
  }

  owed(): readonly OwedReply[] {
    const bySender = new Map<string, Letter[]>();
    for (const letter of this.#letters.values()) {
      const done = this.done[letter.from];
      if (done !== undefined && letter.at <= done) continue;
      const held = bySender.get(letter.from);
      if (held === undefined) bySender.set(letter.from, [letter]);
      else held.push(letter);
    }
    return [...bySender]
      .flatMap(([from, letters]): readonly OwedReply[] => {
        const last = this.#lastWord.get(from);
        const since = letters.filter(({ at }) => last === undefined || at > last);
        const crossed =
          last === undefined
            ? []
            : letters.filter(
                ({ at, kind }) => kind !== 'action' && at <= last && Date.parse(last) - Date.parse(at) < CROSSED_WITHIN_MS,
              );
        const open = [...crossed, ...since].toSorted((one, other) => one.at.localeCompare(other.at));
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
