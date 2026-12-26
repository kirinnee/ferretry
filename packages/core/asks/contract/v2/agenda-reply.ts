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
 *   3. the owner's chat message that names items at its start: `^A6 words` (the composer puts the reference there).
 *   4. a burst of the delivered replies (2), joined by a blank line, in the order they arrived.
 *
 * DEGRADE DIRECTION, as for every reader here: a text not recognised IN FULL is not a reply card and is drawn as the words it is. The
 * owner's words are never cut short, attributed to another item or hidden; a lead's act (`Your lead …`) is never the owner's.
 */

import { parseAgendaMessage } from '../snapshot/agenda-message.ts';
import { ASK_REFERENCE_SIGIL_CLASS } from '../snapshot/ask-reference.ts';
import { COMMIT_ORDER, COMMIT_PRESS } from './commit-press.ts';

/** What a reply says happened, as the card's header names it. */
export type AgendaReplyKind = 'answer' | 'done' | 'dismissed' | 'needs-info' | 'discuss' | 're';

/** One item a reply is about: its id (`A6`) and the title the text itself carried, when it carried one. */
export interface AgendaReplyItem {
  readonly id: string;
  readonly title?: string;
}

/** One reply, read. */
export interface AgendaReplyPart {
  readonly kind: AgendaReplyKind;
  readonly items: readonly AgendaReplyItem[];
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
export interface AgendaReply {
  readonly parts: readonly AgendaReplyPart[];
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

const readDelivered = (form: string): AgendaReplyPart | undefined => {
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
    return { kind: 'answer', items: [item], choice: press ? COMMIT_LABEL : picked, words: typed };
  }
  const words = lines.join('\n').trim();
  if (effect === 'done') return { kind: 'done', items: [item], words };
  if (effect === 'needs-info') return { kind: 'needs-info', items: [item], words };
  return { kind: 'answer', items: [item], words, act: effect };
};

const fromBoardForm = (text: string): AgendaReply | undefined => {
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

const fromDelivered = (text: string): AgendaReply | undefined => {
  const parts: AgendaReplyPart[] = [];
  for (const form of text.trim().split(NEXT)) {
    const part = readDelivered(form);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return { parts };
};

const fromLeadingReference = (text: string): AgendaReply | undefined => {
  const match = LEADING.exec(text);
  if (match === null) return undefined;
  const items = [...(match[1] as string).matchAll(EACH_ID)].map(each => ({ id: each[1] as string }));
  return { parts: [{ kind: 're', items, words: (match[2] as string).trim() }] };
};

/** A text read as the owner's reply on agenda items, or `undefined` when it is anything else. */
export function readAgendaReply(text: string): AgendaReply | undefined {
  return fromBoardForm(text) ?? fromDelivered(text) ?? fromLeadingReference(text);
}
