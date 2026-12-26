/**
 * THE OWNER'S REPLY ON AN AGENDA ITEM, READ BACK FROM THE CHAT.
 *
 * A reply the owner gives about an item reaches the ferret, and so stands in its chat, in one of these shapes. The chat draws each as a
 * card of its own (which item, what was said, what was chosen) instead of raw words; this is the ONE reader of all of them, so the card
 * never disagrees with the writer of any (docs/standards/fact-ownership):
 *
 *   1. a board form: `[answer to ^A5 «title»] words`, `[re ^A5 «title»] …`, `[done …]`, `[dismissed …]`, `[needs more info …]`,
 *      `[discuss …]` — read by `parseAgendaMessage`, the reader that belongs to the writer of them.
 *   2. the ask's own delivery (`deliveryText`): `The owner answered ^A2 (title): chose\n<option>\n<typed words>`, or
 *      `The owner dismissed ^A2 (title); no answer is needed.`
 *   3. the Board's own result item: `The owner pressed "Commit it" on the result of &F2[ and wrote: words]. <the standing order> …` — it names a
 *      TASK, not an item (`task` on the part), and what follows the owner's own words is the ferret's instruction, not theirs.
 *   4. the owner's chat message that names items at its start: `^A6 words` (the composer puts the reference there).
 *   5. a burst of the delivered replies (2), joined by a blank line, in the order they arrived.
 *
 * DEGRADE DIRECTION, as for every reader here: a text not recognised IN FULL is not a reply card and is drawn as the words it is. The
 * owner's words are never cut short, attributed to another item or hidden; a lead's act (`Your lead …`) is never the owner's.
 */

import { parseAgendaMessage } from '../snapshot/agenda-message.ts';
import { ASK_REFERENCE_SIGIL_CLASS } from '../snapshot/ask-reference.ts';
import { COMMIT_ORDER, COMMIT_PRESS } from './commit-press.ts';

/** What a reply says happened, as the card's header names it. */
export type OwnerReplyKind = 'answer' | 'done' | 'dismissed' | 'needs-info' | 'discuss' | 're';

/** One item a reply is about: its id (`A6`) and the title the text itself carried, when it carried one. */
export interface OwnerReplyItem {
  readonly id: string;
  readonly title?: string;
}

/** One reply, read. */
export interface OwnerReplyPart {
  readonly kind: OwnerReplyKind;
  readonly items: readonly OwnerReplyItem[];
  /** The task (`F2`) a Board result item's press is about, when the reply is about a task and not an agenda item. */
  readonly task?: string;
  /** The option the owner PICKED, drawn as a selected choice; absent when they typed or pressed nothing of a list. */
  readonly choice?: string;
  /** What the owner typed. Empty when they said nothing of their own. */
  readonly words: string;
  /** The note under a board answer, when there is one. */
  readonly note?: string;
  /** The act when it is not a plain choice: `approve`, `reject`, `good`, `clarify`, `sent, not everything is done`. */
  readonly act?: string;
}

/** A text made of replies only: one, or a burst. */
export interface OwnerReply {
  readonly parts: readonly OwnerReplyPart[];
}

const ID = '(A[1-9][0-9]*)';
/** `The owner answered ^A2 (title): chose\n…` (the title is on the first line, and may hold `)` and `:` itself). */
const DELIVERED = new RegExp(
  String.raw`^The owner answered ${ASK_REFERENCE_SIGIL_CLASS}${ID} \(([^\n]*)\): ([^\n]*)(?:\n([\s\S]*))?$`,
  'u',
);
const DISMISSED = new RegExp(
  String.raw`^The owner dismissed ${ASK_REFERENCE_SIGIL_CLASS}${ID} \(([^\n]*)\); no answer is needed\.(?:\n([\s\S]*))?$`,
  'u',
);
/** Where a burst's next reply starts: a blank line, then the opening of a delivered reply. */
const NEXT = new RegExp(String.raw`\n\n(?=The owner (?:answered|dismissed) ${ASK_REFERENCE_SIGIL_CLASS}A[1-9])`, 'u');
/** The references at the very start of an owner's chat message (`^A6 `, `^A6, ^A7: `), then the words. */
const LEADING = new RegExp(
  String.raw`^\s*((?:${ASK_REFERENCE_SIGIL_CLASS}A[1-9][0-9]*(?![\w-])[\s,;:]*)+)([\s\S]*)$`,
  'u',
);
const EACH_ID = new RegExp(String.raw`${ASK_REFERENCE_SIGIL_CLASS}${ID}`, 'gu');

/** The press "Commit it" is stored as its id and told as a fixed order: the card says the press, not the order. */
const COMMIT_LABEL = 'Commit it';

/** An option's id (`commit-it`, `send_back`) made readable when no label is known for it; a plain word is left as it is. */
const readable = (picked: string): string =>
  /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/u.test(picked)
    ? `${picked.charAt(0).toUpperCase()}${picked.slice(1).replace(/[-_]/gu, ' ')}`
    : picked;

/** `The owner pressed "<label>" on the result of &F2`, then ` and wrote: <words>` when they wrote any, then the sentence's end. */
const BOARD_PRESS =
  /^The owner pressed "([^"\n]+)" on the result of &([BFIC][1-9][0-9]{0,8})(?: and wrote: ([\s\S]*))?(?:\.|$)/u;

const readDelivered = (form: string): OwnerReplyPart | undefined => {
  const dismissed = DISMISSED.exec(form);
  if (dismissed !== null)
    return {
      kind: 'dismissed',
      items: [{ id: dismissed[1] as string, title: dismissed[2] as string }],
      words: (dismissed[3] ?? '').trim(),
    };
  const match = DELIVERED.exec(form);
  if (match === null) return undefined;
  const item = { id: match[1] as string, title: match[2] as string };
  const effect = match[3] as string;
  const lines = match[4] === undefined ? [] : match[4].split('\n');
  if (effect === 'chose' && lines.length > 0) {
    const [picked, ...rest] = lines as [string, ...string[]];
    const press = picked === COMMIT_PRESS;
    const typed = (press && rest[0] === COMMIT_ORDER ? rest.slice(1) : rest).join('\n').trim();
    return { kind: 'answer', items: [item], choice: press ? COMMIT_LABEL : readable(picked), words: typed };
  }
  const words = lines.join('\n').trim();
  if (effect === 'done') return { kind: 'done', items: [item], words };
  if (effect === 'needs-info') return { kind: 'needs-info', items: [item], words };
  return { kind: 'answer', items: [item], words, act: effect };
};

const fromBoardForm = (text: string): OwnerReply | undefined => {
  const message = parseAgendaMessage(text);
  if (message === undefined) return undefined;
  return {
    parts: message.parts.map(part => ({
      kind: part.kind,
      items: part.items.map(item => ({ id: item.id, title: item.quote })),
      words: part.text,
      ...(part.note === undefined ? {} : { note: part.note }),
    })),
  };
};

const fromDelivered = (text: string): OwnerReply | undefined => {
  const parts: OwnerReplyPart[] = [];
  for (const form of text.trim().split(NEXT)) {
    const part = readDelivered(form);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return { parts };
};

/** The Board's own result item: one press about a task, the owner's words (if any) cut before the ferret's standing order. */
const fromBoardPress = (text: string): OwnerReply | undefined => {
  const match = BOARD_PRESS.exec(text.trim());
  if (match === null) return undefined;
  const wrote = match[3];
  const words = wrote === undefined ? '' : (wrote.split(`. ${COMMIT_ORDER}`)[0] ?? wrote).trim();
  return { parts: [{ kind: 'answer', items: [], task: match[2] as string, choice: match[1] as string, words }] };
};

const fromLeadingReference = (text: string): OwnerReply | undefined => {
  const match = LEADING.exec(text);
  if (match === null) return undefined;
  const items = [...(match[1] as string).matchAll(EACH_ID)].map(each => ({ id: each[1] as string }));
  return { parts: [{ kind: 're', items, words: (match[2] as string).trim() }] };
};

/** A text read as the owner's reply on agenda items, or `undefined` when it is anything else. */
export function readOwnerReply(text: string): OwnerReply | undefined {
  return fromBoardForm(text) ?? fromDelivered(text) ?? fromBoardPress(text) ?? fromLeadingReference(text);
}
