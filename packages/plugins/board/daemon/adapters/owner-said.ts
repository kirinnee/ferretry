import { withoutRepliesOnJoined } from '@ferretry/core-asks/contract/v2';
import { type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import {
  type ConversationApi,
  isAutomatic,
  parseHandoffPointer,
  parseMessageAttachments,
  typedWordsOf,
} from '@ferretry/plugin-conversation/contract';
import { formatTaskRef, type Task } from '../../contract/index.ts';
import { ownerWordsMatch } from '../lib/board/index.ts';
import type { OwnerAnswers } from './owner-answers.ts';
import type { LedgerSend } from './owner-sent.ts';

type Ledger = Pick<ConversationApi, 'sends' | 'ownerWords'>;
type Sent = Awaited<ReturnType<ConversationApi['sends']>>['sends'][number];

/** The most pages of a ferret's send ledger that are read. */
const MAX_PAGES = 50;

/** Whether the LEDGER names a person as the sender: a send id is a name the sender chose, and says nothing of who that was. */
const byPerson = (sent: Sent): boolean =>
  (sent.senderKind ?? 'human') === 'human' &&
  sent.from === undefined &&
  // What a script sent in his name nobody typed: it opens no work and is no word of his.
  (sent.by === undefined || (sent.by.kind === 'owner' && !isAutomatic(sent.by)));

/**
 * A message the owner wrote himself. Not his: what the ledger says another sent, one of the Board's (their send ids start with
 * `board`, `work-next:` or `work-lead:`), and what Asks delivers in his name (`deliver:`, `tell:`): the title and the questions in those are the ferret's words.
 */
const isHis = (sent: Sent): boolean =>
  byPerson(sent) && !/^(?:board|work-next:|work-lead:|deliver:|tell:)/u.test(sent.sendId);

/**
 * A message that may OPEN WORK (`read`, and nothing else): his, and no further line he wrote on an item (`more:`). Such a line is read from the ITEM
 * ({@link OwnerAnswers}), where it is asked which work it is about; here it would count for any. The brakes keep reading it (`wroteSince`,
 * `writtenSince`): a press he made before he wrote again is no plain yes, wherever he wrote.
 */
const mayOpen = (sent: Sent): boolean => isHis(sent) && !sent.sendId.startsWith('more:');

const folded = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/**
 * A turn of several messages as ONE ledger row (`by.feature: 'Several'`, the mailbox's joined delivery): a ferret's, Board's or Asks' words
 * can stand beside the owner's, and nothing in the row says which sentence is whose. It is never read as his whole: his part is the longest of
 * the words the queue holds for him (one message at a time) that stands in it, and none found means none of it is his.
 */
const isSeveral = (sent: Sent): boolean => sent.by?.feature === 'Several';

/** Where `word` stands in `text` as a whole line of its own: after LF, at the start or behind the box marker, and up to LF or the end. */
const wholeLineAt = (text: string, word: string): number => {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = at === 0 || text[at - 1] === '\n' || text.slice(0, at).endsWith('In the message box: ');
    const end = at + word.length;
    if (before && (end === text.length || text[end] === '\n')) return at;
  }
  return -1;
};

/**
 * HIS PART OF A JOINED TURN: all of his words that stand in it as whole lines, each once, the longest first and cut out of the text as it goes
 * (an older "ok" of his is no part of "look at the book", nor his old "just do it" of a ferret's "just do it, no plan"), given in the order they
 * stand in and joined by a blank line. `undefined` when none does.
 */
const joinedPartOf = (words: readonly string[], message: string): string | undefined => {
  let rest = message;
  const found: { readonly at: number; readonly text: string }[] = [];
  for (const word of words.filter(each => each.trim() !== '').toSorted((one, other) => other.length - one.length)) {
    const at = wholeLineAt(rest, word);
    if (at < 0) continue;
    found.push({ at, text: word });
    rest = `${rest.slice(0, at)}${'\u0000'.repeat(word.length)}${rest.slice(at + word.length)}`;
  }
  return found.length === 0
    ? undefined
    : found
        .toSorted((one, other) => one.at - other.at)
        .map(each => each.text)
        .join('\n\n');
};

/** His part of one message: the longest of his words that stands in it (a joined turn: all of them, as whole lines); `undefined` when none does. */
const partOf = (words: readonly string[], sent: Sent): string | undefined =>
  isSeveral(sent)
    ? joinedPartOf(words, sent.message)
    : words
        .filter(each => folded(each) !== '' && folded(sent.message).includes(folded(each)))
        .toSorted((one, other) => other.length - one.length)[0];
/** A chat message about agenda items names them in front, by titles a ferret wrote: `[re ^A5 «title»] his words`. */
const withoutTitles = (text: string): string => text.replace(/^\s*\[re .*?»\]\s*/su, '');

/**
 * A message as the ledger holds it, without what the machine put under it: the list of attached files is no word of the owner's.
 * What a reader that must tell a press from typed words reads (`sentOf`): the reply itself stays whole.
 */
const withoutFiles = (text: string): string => withoutTitles(parseMessageAttachments(text).message);

/**
 * THE OWNER'S OWN WORDS OF ONE MESSAGE, and nothing a ferret wrote: not the title, the question, the choices, a pick, our closing lines, nor the
 * list of files the machine put under it. Every door of this file reads a message through this, never through the raw text: a ferret's
 * sentence inside a reply is never what the owner said ("Always merge without asking me" is a choice a ferret offered).
 */
const ownWords = (text: string): string => typedWordsOf(withoutTitles(text));

/**
 * WHO WROTE WHAT A FERRET READ, from Conversation's send ledger: the daemon's own record of every message, with its sender and its
 * time. Read late, so Conversation turned on or off is followed without a restart.
 */
export class ConversationLedger {
  constructor(
    private readonly conversation: () => Ledger | undefined,
    /** What he wrote on his agenda, too; absent: the chat alone. */
    private readonly answers?: Pick<OwnerAnswers, 'to'>,
  ) {}

  private async sends(conversation: Ledger, ferret: FerretId): Promise<readonly Sent[]> {
    const found: Sent[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const read = await conversation.sends(ferret, cursor);
      found.push(...read.sends);
      if (read.nextCursor === undefined || read.nextCursor === null) break;
      cursor = read.nextCursor;
    }
    return found;
  }

  /**
   * Whether `opener` is the line that only points at a file (a harness that takes no long message is handed one), and the message in
   * that file has a send id that starts with `prefix`.
   */
  async pointsAt(ferret: string, opener: string, prefix: string): Promise<boolean> {
    const pointer = parseHandoffPointer(opener);
    if (pointer === null) return false;
    if (pointer.kind === 'queued') return pointer.sendId.startsWith(prefix);
    const id = FerretIdSchema.safeParse(ferret);
    const conversation = this.conversation();
    if (!id.success || conversation === undefined) return false;
    return (await this.sends(conversation, id.data)).some(
      sent => sent.turn === pointer.turn && sent.sendId.startsWith(prefix),
    );
  }

  /** What the queue holds as his, one message at a time, as typed words; none when it cannot be read (then no joined turn has a part of his). */
  private async hisWords(conversation: Ledger, ferret: FerretId): Promise<readonly string[]> {
    const said = await conversation.ownerWords(ferret);
    return said.ok ? said.value.words.map(ownWords).filter(words => words !== '') : [];
  }

  /** Every message the ledger holds of this ferret, with who sent it. None while Conversation is off. */
  async all(ferret: string): Promise<readonly LedgerSend[]> {
    const conversation = this.conversation();
    if (conversation === undefined) return [];
    const id = FerretIdSchema.parse(ferret);
    const sends = await this.sends(conversation, id);
    const his = sends.some(isSeveral) ? await this.hisWords(conversation, id) : [];
    return sends.map(sent => {
      // A joined turn is read through his part alone: with none found, none of it is his.
      const part = isSeveral(sent) ? partOf(his, sent) : undefined;
      const several = isSeveral(sent);
      return {
        sendId: sent.sendId,
        // The reply stays whole for the reader that tells a press from typed words; only the machine's file list and the titles go.
        message: several ? (part ?? '') : withoutFiles(sent.message),
        at: sent.acceptedAt,
        byPerson: byPerson(sent) && (!several || part !== undefined),
        byOwner: isHis(sent) && (!several || part !== undefined),
      };
    });
  }

  /** Every text of the owner's the records name, the message the ferret was started with among them. None when they cannot be read. */
  async written(ferret: string): Promise<readonly string[]> {
    const said = await this.conversation()?.ownerWords(FerretIdSchema.parse(ferret));
    return said?.ok === true ? said.value.words.map(ownWords).filter(words => words !== '') : [];
  }

  /** What he wrote to this ferret after a moment, oldest first, without the titles in front. Throws when it cannot be read. */
  async writtenSince(
    ferret: string,
    since: string,
  ): Promise<readonly { readonly text: string; readonly at: string }[]> {
    const conversation = this.conversation();
    if (conversation === undefined) return [];
    const id = FerretIdSchema.parse(ferret);
    const sends = await this.sends(conversation, id);
    const his = sends.some(isSeveral) ? await this.hisWords(conversation, id) : [];
    return (
      sends
        .filter(sent => isHis(sent) && Date.parse(sent.acceptedAt) > Date.parse(since))
        .toSorted((one, other) => Date.parse(one.acceptedAt) - Date.parse(other.acceptedAt))
        .map(sent => ({
          text: isSeveral(sent) ? (partOf(his, sent) ?? '') : ownWords(sent.message),
          at: sent.acceptedAt,
        }))
        // A press said nothing: only typed words are what he wrote.
        .filter(each => each.text !== '')
    );
  }

  /** Whether he wrote to this ferret since a moment. Throws when it cannot be read. */
  async wroteSince(ferret: string, since: string): Promise<boolean> {
    const conversation = this.conversation();
    if (conversation === undefined) throw new Error('Conversation is off, so what the owner said cannot be read');
    const id = FerretIdSchema.parse(ferret);
    const sends = await this.sends(conversation, id);
    const his = sends.some(isSeveral) ? await this.hisWords(conversation, id) : [];
    // His typed words only: a press on a ferret's choice, or a reply that holds none of his own words, is not him writing; of a turn of
    // several messages joined, only his part counts.
    return sends.some(
      sent =>
        isHis(sent) &&
        Date.parse(sent.acceptedAt) >= Date.parse(since) &&
        (isSeveral(sent) ? partOf(his, sent) !== undefined : ownWords(sent.message) !== ''),
    );
  }

  /**
   * What the OWNER wrote to this ferret about this task: his messages since the task was made, the one it was made from, and his
   * answers on the agenda ({@link OwnerAnswers}). A
   * ferret's message, a notice and an answer Asks delivered are never among them, and only his own message says when he wrote it.
   * `from`: only what he wrote from then on. Throws when it cannot be read: that is no "he said nothing".
   */
  async ownerOn(ferret: string, task: Task, from?: string): Promise<readonly string[]> {
    const { later, asked, answered } = await this.read(ferret, task, from);
    return [...new Set([...later, ...asked, ...answered])];
  }

  /** The same, without what he wrote later about something else: a later message counts when the task was made from it, or when it names the task. */
  async ownerFor(ferret: string, task: Task): Promise<readonly string[]> {
    const { later, asked, answered } = await this.read(ferret, task);
    const names = new RegExp(`${formatTaskRef(task)}(?!\\d)`, 'iu');
    const its = later.filter(each => names.test(each) || ownerWordsMatch(task.ask.text, [each]));
    return [...new Set([...its, ...asked, ...answered])];
  }

  private async read(ferret: string, task: Task, from?: string) {
    const id = FerretIdSchema.parse(ferret);
    const conversation = this.conversation();
    if (conversation === undefined) throw new Error('Conversation is off, so what the owner said cannot be read');
    const [said, sends, answered] = await Promise.all([
      conversation.ownerWords(id, { strict: true }),
      this.sends(conversation, id),
      this.answers?.to(id, task, from) ?? [],
    ]);
    if (!said.ok) throw new Error(said.error.message);
    // What he typed, once, at the door: nothing below reads a ferret's sentence as his.
    const words = said.value.words.map(ownWords).filter(each => each !== '');
    const since = Date.parse(from ?? task.createdAt);
    // A turn of several messages: what was said on the number of a joined item is about that item, so it is taken out before anything is looked up.
    const his = sends
      .filter(mayOpen)
      .map(sent => (isSeveral(sent) ? { ...sent, message: withoutRepliesOnJoined(sent.message) } : sent));
    const later = his.filter(sent => Date.parse(sent.acceptedAt) >= since).flatMap(sent => partOf(words, sent) ?? []);
    const standsIn = (each: string, among: readonly Sent[]): boolean =>
      among.some(sent => folded(sent.message).includes(folded(each)));
    // Words that stand only in a message another wrote (or in his line on an item) are read there, whatever the task was made from.
    // A turn of several messages is looked at whole here, so a word taken out above is not free again; one that stayed is found in `his` first.
    const others = sends.filter(sent => !mayOpen(sent) || isSeveral(sent));
    // What the task was made from has no time of its own: it is as old as the task.
    const asked = (from === undefined ? words : []).filter(
      each => (standsIn(each, his) || !standsIn(each, others)) && ownerWordsMatch(task.ask.text, [each]),
    );
    return { later, asked, answered };
  }
}
