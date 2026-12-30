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
 * What a ferret wrote (a title, the label of the pressed choice) is one line and is NEVER cut here: a list masks a row's words from the text as written
 * and only then cuts it, and a value the vault masks that is cut first is no longer found. The person's own words stay whole. The words, or the pick, come first
 * and the title last, so a caller's cut takes the title. A reply from a text that holds no title is named by what was done alone.
 *
 * Where it is used: a conversation's list row (preview, latest), its Continue panel (last exchanges), the chat search's hit and the Queue page's
 * waiting row. Copy, `fy logs`, `fy transcript` and the ferret's own delivery stay whole.
 */
import { type OwnerReplyPart, readOwnerReply, splitBurst } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';
import { typedWordsOf, typedWordsOfPart } from './typed-words.ts';

/** A button that is not a choice of the item: the word the button itself carries. */
const BUTTON_WORD: Readonly<Record<string, string>> = {
  approve: 'Approve',
  reject: 'Reject',
  good: 'Good',
  'ask-again': 'Ask again',
};

/** A form's lines in the part's words ("1. Colour: red"): what the machine put there when a form was sent. */
const FORM_LINES = /(?:^|\n)[0-9]+\. /u;

/** The pressed button or choice, as the person read it. `undefined` when no button was pressed. */
const pickedOf = (part: OwnerReplyPart): string | undefined => {
  if (part.nothingAnswered === true) return undefined;
  const button = part.act === undefined ? undefined : BUTTON_WORD[part.act];
  if (button !== undefined) return button;
  if (part.kind !== 'answer') return undefined;
  if (part.choice !== undefined && part.choice.trim() !== '') return part.choice.trim();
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
  const title = part.items.at(0)?.title?.trim() ?? '';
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
  // Each part has its own typed words, read by the one rule for what a person typed (`typedWordsOfPart`).
  return reply.parts.map(part => lineOfPart(part, typedWordsOfPart(part)));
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

/** What a chat search needs of a reply: the words the person typed, and the title of the item the HIT stands in. */
interface ReplyHitParts {
  readonly words: string;
  /** The title of the reply the hit at `at` stands in; `''` when it stands in no reply of the turn (a plain message of it). */
  readonly title: string;
}

/**
 * THE PARTS OF A REPLY A SEARCH HIT IS SHOWN FROM. A hit in the person's own words is shown from those words; a hit only in the question or in a
 * choice stays found, shown as that line with the title before it (never as the person's own words). The search matches the whole text, as it always did.
 * In a turn of several replies the title is the one of the reply the hit at `at` (an index in `text`) stands in, never the first one's.
 * `undefined` for a text that has no reply in it.
 */
export function replyHitParts(text: string, at: number): ReplyHitParts | undefined {
  const message = parseMessageAttachments(text).message.trim();
  const base = Math.max(0, text.indexOf(message));
  let cursor = 0;
  let title: string | undefined;
  let any = false;
  for (const piece of splitBurst(message)) {
    const start = message.indexOf(piece, cursor);
    cursor = start < 0 ? cursor : start + piece.length;
    const reply = readOwnerReply(piece);
    const here =
      reply === undefined || reply.parts.length === 0 ? '' : (reply.parts.at(0)?.items.at(0)?.title?.trim() ?? '');
    any = any || (reply !== undefined && reply.parts.length > 0);
    // The piece a hit stands in is the last one that starts at or before it.
    if (start >= 0 && base + start <= at) title = here;
  }
  return any ? { words: typedWordsOf(message), title: title ?? '' } : undefined;
}
