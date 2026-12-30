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
import { FORM_NOT_FILLED_IN } from './delivery-text.ts';
import { ASK_REFERENCE_SIGIL_CLASS } from '../snapshot/ask-reference.ts';
import { COMMIT_LABEL, COMMIT_ORDER, COMMIT_PRESS } from './commit-press.ts';
import { optionIds } from './item-page.ts';
import { type AskedPart, cutAddedPart } from './reply-part.ts';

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
  /** The option the owner PICKED, drawn as a selected choice; absent when they typed or pressed nothing of a list. */
  readonly choice?: string;
  /**
   * A pick whose LABEL the text does not carry: only an id the daemon made from it (`option-1`, or one cut at 36 letters). It is never drawn as
   * the owner's chosen words, because "Option 1" is not what they pressed; the card says plainly that an option was picked.
   */
  readonly unlabelled?: string;
  /** What the owner typed. Empty when they said nothing of their own. */
  readonly words: string;
  /** The note under a board answer, when there is one. */
  readonly note?: string;
  /** The act when it is not a plain choice: `approve`, `reject`, `good`, `clarify`, `sent, not everything is done`. */
  readonly act?: string;
  /** The task (`F2`) a Board result item's press is about, when the reply is about a task and not an agenda item. */
  readonly task?: string;
  /** What the item asked, as the person read it, when the text says (the added part): each question with its choices, the pressed one marked. */
  readonly asked?: readonly AskedPart[];
  /** The words answered nothing: only a press on the item counts (the line our part ends with). */
  readonly nothingAnswered?: true;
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
const NEXT = new RegExp(
  String.raw`\n\n(?=The owner (?:answered|dismissed|wrote about) ${ASK_REFERENCE_SIGIL_CLASS}A[1-9])`,
  'u',
);
/** `The owner wrote about ^A6 (title):` and the words: a further line on an item, which answers nothing. */
const WROTE_ABOUT = new RegExp(
  String.raw`^The owner wrote about ${ASK_REFERENCE_SIGIL_CLASS}${ID} \(([^\n]*)\):(?:\n([\s\S]*))?$`,
  'u',
);
/** The references at the very start of an owner's chat message (`^A6 `, `^A6, ^A7: `), then the words. */
const LEADING = new RegExp(
  String.raw`^\s*((?:${ASK_REFERENCE_SIGIL_CLASS}A[1-9][0-9]*(?![\w-])[\s,;:]*)+)([\s\S]*)$`,
  'u',
);
const EACH_ID = new RegExp(String.raw`${ASK_REFERENCE_SIGIL_CLASS}${ID}`, 'gu');

/** An option's id (`commit-it`, `send_back`) made readable when no label is known for it; a plain word is left as it is. */
const readable = (picked: string): string =>
  /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/u.test(picked)
    ? `${picked.charAt(0).toUpperCase()}${picked.slice(1).replace(/[-_]/gu, ' ')}`
    : picked;

/** The acts a delivered answer can carry besides a pick, a done and a needs-more-information press (`ANSWER_EFFECTS`, as `deliveryText` says them). */
const KNOWN_ACTS: ReadonlySet<string> = new Set([
  'approve',
  'reject',
  'good',
  'clarify',
  'ask-again',
  'sent, not everything is done',
]);

/** The id the daemon makes from an option's label is cut at this many letters (`slugOf`): one this long may be a label cut in the middle of a word. */
const ID_CUT = 36;

/** What the daemon makes an id of: small letters, digits and dashes. A long label with spaces or capitals is a label, never an id. */
const ID_SHAPE = /^[a-z0-9-]+$/u;

/** The fixed ids an old ask gives its own words ("Approve" is `yes`, "Reject" is `no`): a bracket naming one is never part of the label. */
const FIXED_IDS: ReadonlySet<string> = new Set(['yes', 'no', 'approve', 'reject', 'good']);

/** A pick written as `<label> (<id>)`: the label as the owner saw it, the id behind it. The old form is the id alone. */
const LABELLED = /^([\s\S]*\S) \(([a-z0-9][a-z0-9_-]*)\)$/u;

/**
 * Whether `id` is the id the daemon makes of `label` (`optionIds`: its slug, `-2` after a collision, `option-N` when it has no letters). A
 * bracket that is anything else is part of the label itself ("Keep both (safe)", "Yes (recommended)") and stays.
 */
const isIdOf = (label: string, id: string): boolean => {
  if (FIXED_IDS.has(id)) return true;
  const [base = ''] = optionIds([label]);
  if (id === base) return true;
  if (base.startsWith('option-')) return /^option-[0-9]+$/u.test(id);
  return id.startsWith(`${base}-`) && /^[0-9]+$/u.test(id.slice(base.length + 1));
};

const readDelivered = (form: string): OwnerReplyPart | undefined => {
  const wrote = WROTE_ABOUT.exec(form);
  if (wrote !== null)
    return {
      kind: 're',
      items: [{ id: wrote[1] as string, title: wrote[2] as string }],
      words: (wrote[3] ?? '').trim(),
    };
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
    const [first, ...rest] = lines as [string, ...string[]];
    const labelled = LABELLED.exec(first);
    const withLabel = labelled !== null && isIdOf(labelled[1] as string, labelled[2] as string);
    const picked = withLabel ? (labelled[2] as string) : first;
    const press = picked === COMMIT_PRESS;
    const typed = (press && rest[0] === COMMIT_ORDER ? rest.slice(1) : rest).join('\n').trim();
    const base = { kind: 'answer', items: [item], words: typed } as const;
    if (press) return { ...base, choice: withLabel ? (labelled[1] as string) : COMMIT_LABEL };
    if (withLabel) return { ...base, choice: labelled[1] as string };
    // An id the daemon made from a label (`option-1` when it started with no letter, or cut at 36 letters) is not the owner's words.
    if (/^option-[0-9]+$/u.test(picked)) return { ...base, unlabelled: picked.replace('-', ' ') };
    if (picked.length >= ID_CUT && ID_SHAPE.test(picked)) return { ...base, unlabelled: picked };
    return { ...base, choice: readable(picked) };
  }
  // The note a form answered in words alone ends with is the program's, not the owner's.
  const words = (lines.at(-1) === FORM_NOT_FILLED_IN ? lines.slice(0, -1) : lines).join('\n').trim();
  if (effect === 'done') return { kind: 'done', items: [item], words };
  if (effect === 'needs-info') return { kind: 'needs-info', items: [item], words };
  if (!KNOWN_ACTS.has(effect)) return undefined;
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
    // The part ours adds at the end of a reply (what the item asked) is read off first; what stays is the reply of today.
    const { above, part: added } = cutAddedPart(form);
    const part = readDelivered(above);
    if (part === undefined) return undefined;
    parts.push(
      added === undefined
        ? part
        : {
            ...part,
            ...(added.asked.length === 0 ? {} : { asked: added.asked }),
            ...(added.nothingAnswered === undefined ? {} : { nothingAnswered: true as const }),
          },
    );
  }
  return { parts };
};

/** `The owner pressed "<label>" on the result of &F2`, then ` and wrote: ` (their words follow) or `. ` (the standing order follows). */
const BOARD_PRESS = /^The owner pressed "([^"\n]+)" on the result of &([BFIC][1-9][0-9]{0,8})(?: and wrote: |\. )/u;

/**
 * THE BOARD'S PRESS: the one exact sentence the Board writes when the owner presses "Commit it" on a result, read only in full (the standing
 * order the ferret is told follows it) and ONLY for a text whose SENDER is the Board: the caller says that from the send's own record, never
 * from these words. It is not part of `readOwnerReply`, which reads what the owner typed or an item's delivery: a Board line that begins like
 * either is never read as the owner's reply there. Every other Board line (a takeover, a changed commit) is not read and stays the grey line.
 */
export function readBoardPress(text: string): OwnerReply | undefined {
  const sentence = text.trim();
  const match = BOARD_PRESS.exec(sentence);
  if (match === null) return undefined;
  const rest = sentence.slice(match[0].length);
  // The owner's words, when they wrote any, end where the standing order the ferret is told begins; with none the order follows at once.
  const wrote = match[0].endsWith('wrote: ');
  const end = wrote ? rest.indexOf(`. ${COMMIT_ORDER}`) : rest.startsWith(COMMIT_ORDER) ? 0 : -1;
  if (end < 0) return undefined;
  const words = wrote ? rest.slice(0, end).trim() : '';
  return { parts: [{ kind: 'answer', items: [], task: match[2] as string, choice: match[1] as string, words }] };
}

const fromLeadingReference = (text: string): OwnerReply | undefined => {
  const match = LEADING.exec(text);
  if (match === null) return undefined;
  const items = [...(match[1] as string).matchAll(EACH_ID)].map(each => ({ id: each[1] as string }));
  return { parts: [{ kind: 're', items, words: (match[2] as string).trim() }] };
};

/** A text read as the owner's reply on agenda items, or `undefined` when it is anything else. */
export function readOwnerReply(text: string): OwnerReply | undefined {
  return fromBoardForm(text) ?? fromDelivered(text) ?? fromLeadingReference(text);
}
