/**
 * THE ITEM A REPLY IS ABOUT, AS IT WAS READ (the signature of the reply that holds the item).
 *
 * A reply (a press, words, a further line) is told to the ferret with the item's question and ALL its choices, the pressed one marked in words,
 * so the ferret and the chat card know what the person answered. The item is what the page showed when they replied (`readItemOf`), never
 * what the daemon holds a moment later. What a ferret wrote (title, question, choices) goes in as one line each; the person's own words stay whole.
 * The grammar is `reply-part.ts`; the text of an answer is `deliveryText`; this file is the words that answer nothing and the way back to the person's words.
 */
import { ASK_REFERENCE_SIGIL } from '../snapshot/ask-reference.ts';
import {
  askedLines,
  fencedWords,
  IF_THE_ANSWER,
  lineOf,
  NEEDS_PRESS,
  NO_ANSWER_TO_IT,
  NOTHING_ANSWERED,
  splitFileList,
  WHICH_ONE,
} from './reply-part.ts';
import { type ItemPageBody, optionIds } from './item-page.ts';
import { itemWords, needOf } from './item-words.ts';
import type { AgendaAction } from './topics.ts';
import { readOwnerReply, rewriteWords } from './agenda-reply.ts';

/** One question of the item with its choices, as the person READ them. A form has several, every other item at most one. */
export interface ReplyQuestion {
  /** The id of the form field this question is: its picks are the value of THAT field alone. Absent on an item that is one question. */
  readonly id?: string;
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

/** A title in the head of words about it. It never holds what stands between two items, so no title adds an item that was not sent. */
const titleOf = (item: ReplyItem): string => lineOf(item.title).replaceAll('), ^', ') ^');

/** The press on an item that words went with: the choice he pressed, where the item has choices. */
export interface PressedWith {
  readonly choice?: string | undefined;
}

/**
 * Words about an item that answer nothing. `needsPress`: only a press can allow it (permission, request, spec, design), and the text says so.
 * `pressed`: they went with the answer he pressed, so the choice is marked and nothing says that the item was not answered.
 */
export function aboutItemText(
  item: ReplyItem,
  words: string,
  options?: { readonly needsPress?: boolean; readonly pressed?: PressedWith | undefined },
): string {
  const head = `The owner wrote about ^${item.id} (${titleOf(item)}):`;
  const { pressed } = options ?? {};
  if (pressed !== undefined) {
    const asked = askedLines(item, pressed.choice === undefined ? [] : [pressed.choice]);
    return [head, fencedWords(words), ...(asked.length === 0 ? [] : ['', ...asked])].join('\n');
  }
  const nothing = `${NOTHING_ANSWERED}${options?.needsPress === true ? NEEDS_PRESS : '.'}`;
  return [head, fencedWords(words), '', ...askedLines(item), nothing].join('\n');
}

/** An item that waited while the person wrote. `needsPress`: words are never its yes. */
export interface WaitingItem {
  readonly item: ReplyItem;
  readonly needsPress?: boolean | undefined;
}

/** The most letters the questions and choices of several items take in one message: every one of them is read by the ferret, which wrote them itself. */
const WAITING_TEXT_ROOM = 6_000;

/** What one of several items asked, each line with the item's sign; its title where it has no question this screen has read. */
const askedOfEach = ({ item, needsPress }: WaitingItem): readonly string[] => {
  const sign = `${ASK_REFERENCE_SIGIL}${item.id}${needsPress === true ? ' (only a press on it counts)' : ''}`;
  const questions = item.questions.length === 0 ? [{ question: item.title, choices: [] }] : item.questions;
  return askedLines({
    ...item,
    questions: questions.map(each => ({ ...each, question: `${sign}: ${lineOf(each.question)}` })),
  });
};

/** What several items asked, in their order, until the room is full; from there on each by its sign and title alone. The first always stands whole. */
function askedOfAll(items: readonly WaitingItem[]): readonly string[] {
  let room = WAITING_TEXT_ROOM;
  let full = false;
  return items.flatMap((each, at) => {
    const lines = askedOfEach(each);
    room -= lines.join('\n').length + 1;
    full ||= at > 0 && room < 0;
    return full ? askedOfEach({ ...each, item: { ...each.item, questions: [] } }) : lines;
  });
}

/**
 * Words written while items wait, which this device does not take for the answer of one: a reply that names them all, each with its question and choices.
 * None is answered by it; the ferret reads what the words are for ({@link IF_THE_ANSWER}, {@link WHICH_ONE},
 * {@link NO_ANSWER_TO_IT}): a new wish is no part of an item that only happened to wait.
 */
export function aboutWaitingText(items: readonly [WaitingItem, ...WaitingItem[]], words: string): string {
  const [first, ...others] = items;
  const one = others.length === 0;
  const pressOnly = one && first.needsPress === true;
  const named = items.map(({ item }) => `${ASK_REFERENCE_SIGIL}${item.id} (${titleOf(item)})`);
  const head = `The owner wrote about ${named.join(', ')} (${pressOnly ? NO_ANSWER_TO_IT : one ? IF_THE_ANSWER : WHICH_ONE}):`;
  const asked = one ? askedLines(first.item) : askedOfAll(items);
  return [head, fencedWords(words), '', ...asked, `${NOTHING_ANSWERED}${pressOnly ? NEEDS_PRESS : '.'}`].join('\n');
}

/** The person's own words of a message alone (Edit, Take back): without the item, the question, the choices and our last lines. The text itself when it is no reply. */
export function ownWordsOf(text: string): string {
  // The reader takes our part and our last line off itself, once: doing it here too would cut the person's own lines that look like them.
  const reply = readOwnerReply(text);
  if (reply === undefined || reply.parts.length === 0) return splitFileList(text).bare;
  return reply.parts
    .map(part => part.words)
    .filter(words => words !== '')
    .join('\n\n');
}

/**
 * The same message with other words of the person in it, the item kept (its head, the pick, the question and the choices stay, and so does the
 * note of a form answered in words alone); the new words themselves when the text is no reply. The message is taken apart and written again from its
 * parts, never searched for the old words. A reply of several parts (a burst, or an answer with a chat line after it) is not edited in place: the
 * answer is `undefined`, never the old text back (a Save that changes nothing would say nothing); ask {@link canEditOwnWords} to offer no edit there.
 * `withOwnWords(t, ownWordsOf(t)) === t` for every text of one reply.
 */
export function withOwnWords(text: string, words: string): string | undefined {
  const reply = readOwnerReply(text);
  // The list of files under the message stays where it stands.
  if (reply === undefined || reply.parts.length === 0) return `${words}${splitFileList(text).list}`;
  if (words === ownWordsOf(text)) return text;
  return rewriteWords(text, words);
}

/** Whether the words of this message can be edited in place: a text that is no reply, or one reply. Not a reply of several parts. */
export function canEditOwnWords(text: string): boolean {
  const reply = readOwnerReply(text);
  if (reply === undefined || reply.parts.length === 0) return true;
  return rewriteWords(text, ownWordsOf(text)) !== undefined;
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
    /** The id of the field: its picks are the value of that field alone. */
    readonly id?: string;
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
      ? shown.fields.map(field => ({
          ...(field.id === undefined ? {} : { id: field.id }),
          question: field.question,
          choices: choicesOf(field.options),
        }))
      : shown.question === undefined
        ? []
        : [{ question: shown.question, choices: choicesOf(shown.options) }];
  return {
    item: { id: shown.id.replace(/^[\^@]/u, ''), title: shown.title, questions },
    round: shown.round ?? 1,
    ...(shown.ferret === undefined ? {} : { ferret: shown.ferret }),
  };
}

/** The parts of an agenda a reply is about: what the page was written from (`AgendaRead.agenda`, its rounds with the actions asked in each). */
export interface AgendaOfRound {
  readonly premise: string;
  readonly whereWeAre: string;
  readonly context?: string | undefined;
  readonly rounds: readonly { readonly action: AgendaAction }[];
}

/** The choices of a form field as the person pressed them: a pick is recorded by its label, a yes or no by Yes and No. */
const fieldChoices = (field: Extract<AgendaAction, { type: 'form' }>['fields'][number]): ReplyQuestion['choices'] =>
  field.type === 'yesno'
    ? [
        { id: 'Yes', label: 'Yes' },
        { id: 'No', label: 'No' },
      ]
    : (field.options ?? []).map(option => ({ id: option.label, label: option.label }));

/**
 * THE ITEM OF A ROUND, made once from what the device and the machine both hold (the agenda document, its page, the title and the id): the
 * question is the sentence the person sees as the question on the item's page (`itemWords(...).need`; the title when the page has none), never the
 * whole premise; a choice's choices are the options of the round asked last, a form's questions are its fields' own, a Got it and a Later have a question
 * and no choices. The text of a press written on the device and the one the machine writes agree because both call this.
 */
export function itemOfRound(
  id: string,
  title: string,
  agenda: AgendaOfRound,
  page?: Pick<ItemPageBody, 'overview' | 'need' | 'basis' | 'around' | 'idea' | 'leftOut' | 'type'> | undefined,
): ReplyItem {
  const action = agenda.rounds.at(-1)?.action;
  const need = itemWords({
    premise: agenda.premise,
    whereWeAre: agenda.whereWeAre,
    context: agenda.context,
    page,
  }).need;
  const ask = need ?? needOf(agenda.whereWeAre, action?.type) ?? title;
  const questions: readonly ReplyQuestion[] =
    action?.type === 'choice'
      ? [{ question: ask, choices: action.options.map(option => ({ id: option.id, label: option.label })) }]
      : action?.type === 'form'
        ? action.fields.map(field => ({ id: field.id, question: field.label, choices: fieldChoices(field) }))
        : [{ question: ask, choices: [] }];
  return { id: id.replace(/^[\^@]/u, ''), title, questions };
}

/** An ask that is no agenda (a permission, a plain question, an update), as far as a reply needs it. */
export interface AskOfRow {
  readonly id: string;
  readonly title: string;
  /** `permission`, `input`, `notice`, `choice`, and the like: what the row is. */
  readonly kind: string;
  /** The ask sentence the person saw beside the title. */
  readonly why: string;
  readonly options?: readonly { readonly label: string }[] | undefined;
  readonly fields?:
    | readonly {
        readonly id?: string;
        readonly label: string;
        readonly options?: readonly { readonly label: string }[] | undefined;
      }[]
    | undefined;
}

/**
 * THE ITEM OF AN ASK THAT IS NO AGENDA: the question is the ask sentence (the title when it has none); the choices are its options, a permission's
 * Approve and Reject, nothing for an update or a secret form (an input has no choices and no value: the part names the question only).
 */
export function itemOfAsk(ask: AskOfRow): ReplyItem {
  const question = ask.why.trim() === '' ? ask.title : ask.why;
  const fields = ask.fields ?? [];
  const questions: readonly ReplyQuestion[] =
    ask.kind === 'input'
      ? [{ question, choices: [] }]
      : fields.length > 0
        ? fields.map(field => ({
            ...(field.id === undefined ? {} : { id: field.id }),
            question: field.label,
            choices: (field.options ?? []).map(option => ({ id: option.label, label: option.label })),
          }))
        : [
            {
              question,
              choices:
                ask.options !== undefined && ask.options.length > 0
                  ? ask.options.map(option => ({ id: option.label, label: option.label }))
                  : ask.kind === 'permission'
                    ? [
                        { id: 'approve', label: 'Approve' },
                        { id: 'reject', label: 'Reject' },
                      ]
                    : [],
            },
          ];
  return { id: ask.id.replace(/^[\^@]/u, ''), title: ask.title, questions };
}
