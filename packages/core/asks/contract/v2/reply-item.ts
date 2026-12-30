/**
 * THE ITEM A REPLY IS ABOUT, AS IT WAS READ (the signature of the reply that holds the item).
 *
 * A reply (a press, words, a further line) is told to the ferret with the item's question and ALL its choices, the pressed one marked in words,
 * so the ferret and the chat card know what the person answered. The item is what the page showed when they replied (`readItemOf`), never
 * what the daemon holds a moment later. What a ferret wrote (title, question, choices) goes in as one line each; the person's own words stay whole.
 * The grammar is `reply-part.ts`; the text of an answer is `deliveryText`; this file is the words that answer nothing and the way back to the person's words.
 */
import { askedLines, fencedWords, lineOf, NEEDS_PRESS, NOTHING_ANSWERED } from './reply-part.ts';
import { optionIds } from './item-page.ts';
import { readOwnerReply, rewriteWords } from './agenda-reply.ts';

/** One question of the item with its choices, as the person READ them. A form has several, every other item at most one. */
export interface ReplyQuestion {
  readonly question: string;
  readonly choices: readonly { readonly id: string; readonly label: string }[];
}

/** The item a reply is about, as it was read. */
export interface ReplyItem {
  /** `A5`, without its sign. */
  readonly id: string;
  readonly title: string;
  readonly questions: readonly ReplyQuestion[];
}

/** Words about an item that answer nothing. `needsPress`: only a press can allow it (permission, request, spec, design), and the text says so. */
export function aboutItemText(item: ReplyItem, words: string, options?: { readonly needsPress?: boolean }): string {
  const head = `The owner wrote about ^${item.id} (${lineOf(item.title)}):`;
  const nothing = `${NOTHING_ANSWERED}${options?.needsPress === true ? NEEDS_PRESS : '.'}`;
  return [head, fencedWords(words), '', ...askedLines(item), nothing].join('\n');
}

/** The person's own words of a message alone (Edit, Take back): without the item, the question, the choices and our last lines. The text itself when it is no reply. */
export function ownWordsOf(text: string): string {
  // The reader takes our part and our last line off itself, once: doing it here too would cut the person's own lines that look like them.
  const reply = readOwnerReply(text);
  if (reply === undefined || reply.parts.length === 0) return text;
  return reply.parts
    .map(part => part.words)
    .filter(words => words !== '')
    .join('\n\n');
}

/**
 * The same message with other words of the person in it, the item kept (its head, the pick, the question and the choices stay, and so does the
 * note of a form answered in words alone); the new words themselves when the text is no reply. The message is taken apart and written again from its
 * parts, never searched for the old words. A burst of several replies is not edited in place: the text comes back as it was (the caller can ask
 * first). `withOwnWords(t, ownWordsOf(t)) === t` for every text of one reply.
 */
export function withOwnWords(text: string, words: string): string {
  const reply = readOwnerReply(text);
  if (reply === undefined || reply.parts.length === 0) return words;
  if (words === ownWordsOf(text)) return text;
  return rewriteWords(text, words) ?? text;
}

/** What the outbox keeps beside an answer: the item as read, its round, and whom the machine will tell. Made by one function from the round on screen. */
export interface ReadItem {
  readonly item: ReplyItem;
  readonly round: number;
  readonly ferret?: string;
}

/** The round the page holds, as far as a reply needs it: made by the page, read here (no import of the page's own types). */
export interface ShownRound {
  /** `A5`, with or without its sign. */
  readonly id: string;
  readonly title: string;
  readonly round?: number;
  readonly ferret?: string;
  /** The question of a choice or a got-it. */
  readonly question?: string;
  /** The choices of a choice, in the order shown; the id is the daemon's own (`optionIds` of the labels) when the page has none. */
  readonly options?: readonly { readonly label: string; readonly id?: string }[];
  /** A form's fields: each is a question, with its choices when it has them. */
  readonly fields?: readonly {
    readonly question: string;
    readonly options?: readonly { readonly label: string; readonly id?: string }[];
  }[];
}

const choicesOf = (options: ShownRound['options']): ReplyQuestion['choices'] => {
  const labels = (options ?? []).map(option => option.label);
  const ids = optionIds(labels);
  return (options ?? []).map((option, at) => ({ id: option.id ?? (ids[at] as string), label: option.label }));
};

/** The item of a reply, made from the round on screen: ONE function, so the card of the press and the machine's text agree. */
export function readItemOf(shown: ShownRound): ReadItem {
  const questions: ReplyQuestion[] =
    shown.fields !== undefined && shown.fields.length > 0
      ? shown.fields.map(field => ({ question: field.question, choices: choicesOf(field.options) }))
      : shown.question === undefined
        ? []
        : [{ question: shown.question, choices: choicesOf(shown.options) }];
  return {
    item: { id: shown.id.replace(/^[\^@]/u, ''), title: shown.title, questions },
    round: shown.round ?? 1,
    ...(shown.ferret === undefined ? {} : { ferret: shown.ferret }),
  };
}
