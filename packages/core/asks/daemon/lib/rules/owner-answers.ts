import type { AsksApiV2 } from '../../../contract/v2/api.ts';
import { isOwner } from '../../../contract/v2/authority.ts';
import type { AskFull } from '../../../contract/v2/find.ts';

/**
 * WHAT THE OWNER TYPED IN AN ANSWER ON AN ITEM, as a source for the rules a ferret writes down (`source.ts`).
 *
 * The owner answers mostly on the agenda, and the words of that answer reach the ferret as "[answer to ^A5 …]" sent by Asks, which a
 * reader of the owner's chat messages must not take for something the owner typed (it holds the item's own texts, written by the
 * ferret). So the typed words are read where they are kept, Asks' own store: an answer given by the owner (`host` or a paired
 * device, never a lead ferret over its sub-ferret), and only its `text`. A picked option, a form's labels and an item's title are
 * the ferret's words and are never returned. Each text is returned whole, as typed, for the source check to take whole sentences from.
 *
 * Pure but for the two reads it is handed. A read that fails is thrown to the caller: a failed read is never "the owner typed nothing".
 */

/** The two reads of Asks' own store the source needs: the ferret's answered items, and one item in full. */
export interface OwnerAnswerReads {
  /** The refs of the ferret's items that have an answer, any number of pages. */
  answeredRefs(ferret: string): Promise<readonly string[]>;
  show(ref: string): Promise<Pick<AskFull, 'answer' | 'answeredBy'> | undefined>;
}

/** The typed text of one answer, or `undefined` when it carries none. */
const typedText = (answer: unknown): string | undefined => {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { text } = answer as { readonly text?: unknown };
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : undefined;
};

/** What the owner typed in answers on this ferret's items, each whole, oldest items first as the store lists them. */
export async function ownerTypedAnswers(ferret: string, reads: OwnerAnswerReads): Promise<readonly string[]> {
  const texts: string[] = [];
  for (const ref of await reads.answeredRefs(ferret)) {
    const item = await reads.show(ref);
    if (item === undefined || item.answeredBy === undefined || !isOwner(item.answeredBy)) continue;
    // A late allow to an expired Request (`ask-again`) carries a sentence of the daemon's, stored under the owner's name.
    if ((item.answer as { readonly effect?: unknown } | undefined)?.effect === 'ask-again') continue;
    const text = typedText(item.answer);
    if (text !== undefined) texts.push(text);
  }
  return [...new Set(texts)];
}

/** The reads above over Asks' own store: the ferret's answered (or since archived) items, paged, and each one in full. */
export function ownerAnswerReadsOf(asks: Pick<AsksApiV2, 'find' | 'show'>): OwnerAnswerReads {
  return {
    answeredRefs: async ferret => {
      const refs: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await asks.find({
          in: `ferret:${ferret}`,
          state: ['answered', 'archived'],
          limit: 200,
          ...(cursor === undefined ? {} : { cursor }),
        });
        refs.push(...page.rows.map(row => row.id));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return refs;
    },
    show: async ref => await asks.show(ref as never),
  };
}
