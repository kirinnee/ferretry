/**
 * A REPLY TO AN AGENDA ITEM AS ONE SHORT LINE, for every place the owner reads a message in a list rather than in the chat.
 *
 * What a ferret receives for a press is long: "The owner answered ^A7 (title): chose …", then the question and ALL the choices. The ferret needs
 * all of it and goes on getting it. A person reading "last words" on a card, a headline, the last exchanges of a conversation or a waiting row
 * reads what they DID. Every list that shows a message the owner sent takes it through here, so the sentence is one function and a place cannot
 * word it differently. A number says nothing in a list, so the item is named by its TITLE (the reply's own text carries it), never by `^A5`:
 *
 *   - a press alone:               Picked "Ferns": Which bed first
 *   - a press and words:           Ferns: but only the front row
 *   - words alone on an item:      the words, as the person typed them
 *   - Approve, Reject, Good:       the button's own word in the place of the pick (Picked "Approve": Open the door)
 *   - a to-do:                     Done: Paint the door      (Sent: … while steps are open)
 *   - a form:                      Filled in: Plan the planting; with words typed in the box: just those words
 *   - dismissed, needs more info:  Dismissed: …, Needs more info: …
 *   - several replies:             the first line, then "and 2 more"
 *   - a message that is no reply:  the text as it is (the caller makes it one line and cuts it, as before)
 *
 * What a ferret wrote (a title, the label of the pressed choice) is one line; the person's own words stay whole. The words, or the pick, come first
 * and the title last, so a caller's cut takes the title. A reply from a text that holds no title is named by what was done alone.
 *
 * Where it is used: a conversation's list row (preview, latest), its Continue panel (last exchanges), the chat search's hit and the Queue page's
 * waiting row. Copy, `fy logs`, `fy transcript` and the ferret's own delivery stay whole.
 */
import { type OwnerReplyPart, readOwnerReply, splitBurst } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';
import { typedWordsOf } from './typed-words.ts';

/** A pressed choice's label is shown to this many letters: it is a ferret's, and a long one would push the title off the line. */
const LABEL_MAX = 60;

/** A button that is not a choice of the item: the word the button itself carries. */
const BUTTON_WORD: Readonly<Record<string, string>> = {
  approve: 'Approve',
  reject: 'Reject',
  good: 'Good',
  'ask-again': 'Ask again',
};

/** A form's lines in the part's words ("1. Colour: red"): what the machine put there when a form was sent. */
const FORM_LINES = /(?:^|\n)[0-9]+\. /u;

const clipped = (label: string): string => {
  const one = label.replace(/\s+/gu, ' ').trim();
  return one.length <= LABEL_MAX ? one : `${one.slice(0, LABEL_MAX - 1).trimEnd()}…`;
};

/** The pressed button or choice, as the person read it. `undefined` when no button was pressed. */
const pickedOf = (part: OwnerReplyPart): string | undefined => {
  if (part.nothingAnswered === true) return undefined;
  const button = part.act === undefined ? undefined : BUTTON_WORD[part.act];
  if (button !== undefined) return button;
  if (part.kind !== 'answer') return undefined;
  if (part.choice !== undefined && part.choice.trim() !== '') return clipped(part.choice);
  return part.unlabelled === undefined ? undefined : 'an option';
};

/** What a press with no pick says, as the head of its line. `undefined`: the part is words. */
const headOf = (part: OwnerReplyPart): string | undefined => {
  if (part.nothingAnswered === true) return undefined;
  if (part.kind === 'dismissed') return 'Dismissed';
  if (part.kind === 'needs-info') return 'Needs more info';
  const sent = part.act === 'sent, not everything is done';
  if (part.kind !== 'done' && !sent) return undefined;
  if (FORM_LINES.test(part.words)) return 'Filled in';
  return sent ? 'Sent' : 'Done';
};

/** The line of ONE reply: the words if the person typed any, else what was pressed, then the item's title. */
const lineOfPart = (part: OwnerReplyPart, words: string): string => {
  const title = part.items.at(0)?.title?.replace(/\s+/gu, ' ').trim() ?? '';
  const named = (head: string): string => (title === '' ? head : `${head}: ${title}`);
  const picked = pickedOf(part);
  if (picked !== undefined) return words === '' ? named(`Picked "${picked}"`) : `${picked}: ${words}`;
  if (words !== '') return words;
  return named(headOf(part) ?? 'Wrote about it');
};

/** The lines of one message of a turn, or `undefined` when it is no reply. */
const linesOfPiece = (piece: string): readonly string[] | undefined => {
  const reply = readOwnerReply(piece);
  if (reply === undefined || reply.parts.length === 0) return undefined;
  // The words of a reply of one part are read by the one rule for what a person typed; a message of several parts names what was done alone.
  const words = reply.parts.length === 1 ? typedWordsOf(piece) : '';
  return reply.parts.map(part => lineOfPart(part, words));
};

/**
 * The line a list shows for a message the owner sent. A message that is no reply (and a turn with no reply in it) comes back as it is, so a
 * list that cut it before cuts it the same way now.
 */
export function replyLineOf(text: string): string {
  const message = parseMessageAttachments(text).message.trim();
  const lines: string[] = [];
  let anyReply = false;
  for (const piece of splitBurst(message)) {
    const said = linesOfPiece(piece);
    if (said === undefined) {
      if (piece.trim() !== '') lines.push(piece.trim());
      continue;
    }
    anyReply = true;
    lines.push(...said);
  }
  if (!anyReply) return text;
  const [first = '', ...rest] = lines;
  return rest.length === 0 ? first : `${first} and ${String(rest.length)} more`;
}

/** What a chat search needs of a reply: the words the person typed, and the title of the item (the first reply's). `undefined` for a text that is no reply. */
interface ReplyHitParts {
  readonly words: string;
  readonly title: string;
}

/**
 * THE PARTS OF A REPLY A SEARCH HIT IS SHOWN FROM. A hit in the person's own words is shown from those words; a hit only in the question or in a
 * choice stays found, shown as that line with the title before it (never as the person's own words). The search matches the whole text, as it always did.
 */
export function replyHitParts(text: string): ReplyHitParts | undefined {
  const message = parseMessageAttachments(text).message.trim();
  for (const piece of splitBurst(message)) {
    const reply = readOwnerReply(piece);
    if (reply === undefined || reply.parts.length === 0) continue;
    const title = reply.parts.at(0)?.items.at(0)?.title?.replace(/\s+/gu, ' ').trim() ?? '';
    return { words: typedWordsOf(message), title };
  }
  return undefined;
}
