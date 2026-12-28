/**
 * WHICH OPEN TOPIC THE OWNER'S OWN MESSAGE NAMES (docs/board.md "A wish for a topic that is there already"). A ferret puts a task on a topic it did not raise only
 * when he named it, by its number or by its whole title with the word "topic" or a # beside it. IN DOUBT HE NAMED NONE: the ferret then asks him in its item.
 *
 * Pure: whose words these are is read elsewhere, from the stored messages (`ConversationLedger.ownerFor`).
 */
import { topicReference } from '@ferretry/core-asks/contract/v2';

export interface OpenTopic {
  /** `A20`; people read `#T20`. */
  readonly id: string;
  readonly title: string;
}

const folded = (text: string): string => text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
/** Only what a pattern reads as more than itself: with the flag `u` a \ before any other sign (a hyphen) makes the pattern invalid. */
const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');
/** What stands before a name that says the opposite: "not on the topic Garden", "instead of #T3". */
const NOT = /\b(?:not|never|no|without|except|instead of|don['’]t|isn['’]t)\b[^.!?;\n]{0,24}$/iu;
/** A quoted line is somebody else's words. */
const ownLines = (message: string): string =>
  message
    .split('\n')
    .filter(line => !/^\s*>/u.test(line))
    .join(' ');

/** The open topics one message names. A title that stands inside a longer one that fits too is not named ("Garden" in "the topic Garden shop"). */
export const topicsNamedIn = (message: string, open: readonly OpenTopic[]): ReadonlySet<string> => {
  const text = folded(ownLines(message));
  const found: { readonly id: string; readonly from: number; readonly to: number }[] = [];
  const look = (id: string, pattern: string): void => {
    for (const match of text.matchAll(new RegExp(pattern, 'gu')))
      if (!NOT.test(text.slice(0, match.index)))
        found.push({ id, from: match.index, to: match.index + match[0].length });
  };
  for (const { id, title } of open) {
    look(
      id,
      `(?:(?<![\\p{L}\\p{N}])topic:? |#)#?${escaped(folded(topicReference(id)).replace(/^#/u, ''))}(?![\\p{L}\\p{N}])`,
    );
    const name = escaped(folded(title));
    if (name === '') continue;
    const quoted = `["“”'‘’«»]?${name}["“”'‘’«»]?`;
    look(id, `(?:(?<![\\p{L}\\p{N}])topic:? |#)${quoted}(?![\\p{L}\\p{N}])`);
    look(id, `(?<![\\p{L}\\p{N}])${quoted} topic(?![\\p{L}\\p{N}])`);
  }
  return new Set(
    found
      .filter(
        one =>
          !found.some(
            other =>
              other.id !== one.id &&
              other.from <= one.from &&
              other.to >= one.to &&
              other.to - other.from > one.to - one.from,
          ),
      )
      .map(({ id }) => id),
  );
};
