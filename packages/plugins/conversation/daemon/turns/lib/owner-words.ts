import { readOwnerReply } from '@ferretry/core-asks/contract/v2';
import { promptOfAssignedTask } from '@ferretry/core-ferrets/contract';
import { type QueueAuthor, type QueuedMessage, withoutCarriedNotes } from '@ferretry/core-mailbox/contract';
import { typedWordsOf } from '../../../contract/typed-words.ts';
import { readVoiceMessage } from '../../../contract/voice-markers.ts';
import { withoutAttachmentSection } from '../../attachments/lib/initial-attachments.ts';
import type { SessionId } from '../../seams/ferret-id.ts';
import type { SendRecord } from '../../seams/ledger-types.ts';

/** One turn document of a ferret (`turn-NNN.md`) and, when Ferretry wrote one beside it, who the document is from. */
export interface TurnDocument {
  readonly turn: number;
  readonly text: string;
  /** The author record beside the document (`turn-NNN.by.json`); absent when there is none. */
  readonly by?: QueueAuthor | undefined;
}

/**
 * A ferret's turn documents, as the store that wrote them reads them back. Strict reads throw on anything unreadable
 * (a document that vanished mid-read, an author record that does not parse); a best-effort read skips what it cannot
 * read.
 */
export interface TurnDocuments {
  list(id: SessionId, options: { readonly strict: boolean }): Promise<readonly TurnDocument[]>;
}

/**
 * No turn documents: what this daemon has until the terminal seam lands. Nothing types a turn into a ferret yet, so no
 * turn document is ever written and there is nothing to read; the owner's words come from the queue and the send ledger
 * alone. The store that writes turn documents brings the `TurnDocuments` that reads them back.
 */
export const NO_TURN_DOCUMENTS: TurnDocuments = { list: async () => [] };

/** The first line of a ferret's message, as it is wrapped for the agent: everything under it is the ferret's. */
const FROM_FERRET = /^\[(?:message|reply|question) from ferret\b/u;

/** The first line of a message nobody typed (`automaticMessage`): everything under it is a script's or Ferretry's. */
const FROM_NOBODY = /^\[automatic message · /u;

/** A burst of ferrets' messages, as the mailbox heads it: "[2 messages from ferrets, oldest first …". */
const FROM_FERRETS_BURST = /^\[\d+ messages? from ferrets?\b/u;

/**
 * The first lines that mark a paragraph as Ferretry's own notice when nothing recorded who sent it: the board's, the
 * Warden's, the turn-end checks', a restart's. An agenda answer the owner gave (`[answer to !A…`, `[re !A…`) is the
 * owner's and is not here.
 */
const NOTICES: readonly RegExp[] = [
  /^\[(?:ferretry|board|attention check|instructions updated)\]/u,
  /^&[A-Z]+\d+ (?:PR #\d+ CI is red|has had no activity|was reopened by|can go ahead)\b/u,
  /^&[A-Z]+\d+ → /u,
  /^Your card &[A-Z]+\d+\b/u,
  /^The owner marked &[A-Z]+\d+/u,
  /^The wait you declared\b/u,
  /^The Warden\b/u,
  /^Ferretry (?:restarted|could not|changed)\b/u,
  /^You changed code this turn without a card\b/u,
  /^You were (?:stopped|killed|migrated|revived)\b/u,
  /^Continue the assigned task\b/u,
  /^!?A\d+ (?:was answered|ended without a value)\b/u,
];

const firstLine = (text: string): string => text.trimStart().split('\n', 1)[0] ?? '';

/**
 * What Asks and the rules panel start the messages they type for the owner with (the messages stored before they named themselves), and the
 * brief Board hands a ferret it starts on a task (`startOnTaskBrief` in Board's start-on-task.ts, which pins these words in its own test): a
 * summary, progress and context that FERRETS wrote on the card, so none of it is the owner's typing.
 */
const OPENINGS: readonly RegExp[] = [
  FROM_NOBODY,
  /^The owner asked you to take over task &/u,
  ...NOTICES,
  /^The owner (?:answered|dismissed|removed|changed|wrote about) /u,
  /^\[answer to [\^!]/u,
  /^\[re [\^!]/u,
];

/** The reply of the owner that Asks writes about an item: what stands around the person's own words is a ferret's (its question, its choices) and ours. */
const OWNER_REPLY = /^The owner (?:answered|wrote about) /u;

/**
 * What the person TYPED in such a reply (`null`: nothing: a press, or words about nothing), or `undefined` when the text is no reply Asks can read.
 * A ferret's question and choices stand in every reply now, so the whole text is never the person's.
 */
const typedInReply = (text: string): string | null | undefined => {
  if (!OWNER_REPLY.test(firstLine(text)) || readOwnerReply(text) === undefined) return undefined;
  const typed = typedWordsOf(text).trim();
  return typed === '' ? null : typed;
};

/** What of a part Asks delivered is the person's: the words they typed in a reply, else the part as it stands. */
const narrowed = (part: string | null): string | null => {
  if (part === null) return null;
  const typed = typedInReply(part);
  if (typed !== undefined) return typed;
  // Not one reply (several messages joined, a chat line beside an answer): a ferret's question and choices come out wherever they stand.
  const rest = typedWordsOf(part);
  if (rest === part) return part;
  return rest.trim() === '' ? null : rest.trim();
};

/** Whether a text opens as one of Ferretry's own does (a notice, an agenda answer it relays): never what a person typed. */
export const openedByFerretry = (text: string): boolean => OPENINGS.some(pattern => pattern.test(firstLine(text)));

/**
 * The owner's part of a message with no recorded sender: `null` for a ferret's, and otherwise every paragraph but
 * Ferretry's notices, which a busy ferret is handed in the same delivery as the owner's next message.
 */
export const ownerPartOf = (delivered: string): string | null => {
  const text = withoutCarriedNotes(delivered);
  if (FROM_FERRET.test(firstLine(text)) || FROM_NOBODY.test(firstLine(text))) return null;
  const kept = text
    .split(/\n[ \t]*\n/u)
    .filter(paragraph => paragraph.trim() !== '' && !NOTICES.some(pattern => pattern.test(firstLine(paragraph))));
  return kept.length === 0 ? null : kept.join('\n\n').trim();
};

/**
 * What of a message is the owner's: all of it when the record says they sent it with no part of Ferretry named, else {@link ownerPartOf}
 * (Asks) or nothing (Board, Lessons, Writing).
 * `typed` is the stricter reading the rules a ferret writes down are checked against: only what a person TYPED. A send that names a
 * part of Ferretry (`by.feature`: Board, Asks, Lessons, Writing) is that part's words, not the owner's, and so is a burst of ferrets'
 * messages no record heads; the owner speaking (Voice names none) keeps the words only, its marks off.
 */
const ownerPart = (by: QueueAuthor | undefined, text: string, typed = false): string | null => {
  if (typed) {
    if (by !== undefined && (by.kind !== 'owner' || by.feature !== undefined)) return null;
    if (FROM_FERRETS_BURST.test(firstLine(text))) return null;
    const part = by === undefined ? ownerPartOf(text) : text;
    if (part === null) return null;
    const spoken = readVoiceMessage(part);
    const words = (spoken === null ? part : spoken.words).trim();
    // An answer or words about an item: only what the person typed in it, never the ferret's question or the choices beside it.
    const replied = typedInReply(words);
    if (replied !== undefined) return replied === null || openedByFerretry(replied) ? null : replied;
    // A text that opens as Ferretry's own do (the old "[answer to …]" form too) is never what a person typed, whatever it holds after the opening.
    if (openedByFerretry(words)) return null;
    const own = typedWordsOf(words).trim();
    if (own !== words) return own === '' || openedByFerretry(own) ? null : own;
    // Nothing of Ferretry's own opened it (checked above), so the message as it stands is what the person typed.
    return words === '' ? null : words;
  }
  if (by === undefined) return narrowed(ownerPartOf(text));
  if (by.kind !== 'owner') return null;
  // A send that names a part of Ferretry carries that part's words, not the owner's (Board's notice holds a task title a ferret wrote). Asks'
  // delivery of an answer is the one exception, and even there Ferretry's own paragraphs come out.
  // An ordinary chat message may be about an item (the box beside an item sends one that way): its words are the typed ones, never the item's.
  if (by.feature === undefined) return narrowed(text);
  return by.feature === 'Asks' ? narrowed(ownerPartOf(text)) : null;
};

/**
 * A turn DOCUMENT's text as the owner's words. The first message of a ferret is stored as the turn-one document (`assignedTaskDocument`: a
 * heading of Ferretry's above the message) with the section of its attachments, also Ferretry's, below it; both come off, so the sentence
 * check of the rules reads only the message (left on, the heading is read as a heading that is no plain label and nothing under it counts).
 * Every other document (a send's, a revive's) is read as it is; a message in the queue never goes through here.
 */
const documentWords = (delivered: string): string => {
  const text = withoutCarriedNotes(delivered);
  const prompt = promptOfAssignedTask(text);
  return prompt === undefined ? text : withoutAttachmentSection(prompt);
};

/** A person's message in the queue (one a ferret or Ferretry sent says so), as far as it is the owner's. */
const queuedByOwner = (message: QueuedMessage, typed = false): string | null =>
  message.sender === 'human' ? ownerPart(message.by, message.text, typed) : null;

/** A person's send (no sending ferret; a ferret's or Ferretry's says so), as far as it is the owner's. */
const sentByOwner = (
  record: Pick<SendRecord, 'senderKind' | 'from' | 'by' | 'message' | 'batch'>,
  typed = false,
): string | null =>
  (record.senderKind ?? 'human') === 'human' &&
  record.from === undefined &&
  // A turn that holds ferrets' messages beside the owner's (one ledger row for the whole turn, written before a row said so with
  // `by.feature: 'Several'`) is nobody's typed words: the owner's own part is read from the queue, one message at a time.
  !(typed && record.batch !== undefined && record.batch.length > 0)
    ? ownerPart(record.by, record.message, typed)
    : null;

/** What a ferret's record says of how its conversation began: the facts {@link startedByAPerson} and {@link isACopy} read. */
export interface ConversationBeginning {
  readonly parent?: unknown;
  readonly birth?: string;
  /** The fork receipt: set on a ferret cut from another ferret's conversation. */
  readonly spendFrom?: unknown;
  /** The lineage back to a Copy to another login: set on the new ferret that copy made. */
  readonly transferredFrom?: unknown;
  /** What each launch that said something left behind; `fresh` is whether it opened a NEW conversation. Oldest first, the newest 200 kept. */
  readonly launches?: readonly { readonly fresh: boolean }[];
}

/** How many launches a record keeps (the contract caps `launches` at 200): a full list may have lost the first one. */
const LAUNCHES_KEPT = 200;

/**
 * Whether this ferret is a COPY of another one's conversation: cut from it (a fork's receipt) or made from it by a Copy to another login.
 * What such a ferret holds in turn documents the other ferret wrote first. A ferret the registry does not know is taken for one (a doubt is a copy).
 */
export const isACopy = (ferret: ConversationBeginning | undefined): boolean =>
  ferret === undefined || ferret.spendFrom !== undefined || ferret.transferredFrom !== undefined;

/**
 * Whether the FIRST message of this ferret is the owner's own: the ferret began a conversation of its OWN, and a person started it. Birth says who
 * pressed Start, not who wrote turn one: a person who forks a helper makes a ferret born `person` with no parent whose turn one is the lead's brief.
 * So all of these must hold: birth `person`, no parent, no fork receipt (`spendFrom`), no `transferredFrom` (Copy to another login), and the FIRST
 * launch opened a new conversation (it did not continue one taken in from outside). `earlierConversation` is not the test: it is sticky and is also set
 * by a `/clear` of an ordinary ferret. Anything unknown is no: a record with no launch evidence, or a full list of launches that may have lost the first.
 * A ferret the daemon started (Board on a task, the Warden's investigator, the lesson miner, a pack's builder), another ferret started, one with no
 * birth recorded and one the registry does not know are not either: what they were first told is words other parts of Ferretry or ferrets wrote.
 * The typed reading leaves its turn one out then.
 */
export const startedByAPerson = (ferret: ConversationBeginning | undefined): boolean =>
  ferret !== undefined &&
  ferret.parent === undefined &&
  ferret.birth === 'person' &&
  !isACopy(ferret) &&
  ferret.launches !== undefined &&
  ferret.launches.length < LAUNCHES_KEPT &&
  ferret.launches[0]?.fresh === true;

export interface OwnerWordsSources {
  readonly queue: { list(id: SessionId): Promise<readonly QueuedMessage[]> };
  /** Every send to the ferret, with who sent it and the turn it started. */
  readonly sends: {
    list(
      id: SessionId,
    ): Promise<readonly Pick<SendRecord, 'senderKind' | 'from' | 'by' | 'message' | 'turn' | 'batch'>[]>;
  };
  readonly turns: TurnDocuments;
  /** Whether a ferret started this one: a lineage that cannot be read cannot prove the owner wrote the first turn. */
  readonly startedByFerret: (id: SessionId) => Promise<boolean>;
  /** Whether the first message was a person's own ({@link startedByAPerson}); asked only by the typed reading. A lookup that cannot be read is no. */
  readonly startedByPerson: (id: SessionId) => Promise<boolean>;
  /** Whether the ferret is a copy of another one's conversation ({@link isACopy}); asked only by the typed reading. A lookup that cannot be read is yes. */
  readonly isCopy: (id: SessionId) => Promise<boolean>;
}

/**
 * WHAT THE OWNER SAID TO A FERRET, for deciding whether a card's ask is theirs (Board's private choice), from three
 * records (today's `SessionOwnerWords`, the file reads moved behind {@link TurnDocuments}):
 *
 * - the queue (any state), whose messages say who sent them;
 * - the send ledger, which records every send's sender (`senderKind`, `by`) and the turn it started: the daemon's own
 *   record, reaching back before the queue existed;
 * - every turn document no send accounts for: a revive's, or one from before the ledger. One with an author record
 *   beside it (`turn-NNN.by.json`) is the owner's only when that record says so.
 *
 * A message with no recorded author is the owner's unless it is wrapped as a ferret's, less any paragraph that is
 * Ferretry's own notice ({@link ownerPartOf}). The first turn of a ferret another ferret started is that ferret's
 * brief, so it is left out.
 *
 * Best effort by default, so an ordinary create can use whatever is readable. A STRICT read rejects any failed lookup,
 * never taking "nobody spoke" for "nothing could be read".
 */
export class OwnerWordsReader {
  constructor(private readonly sources: OwnerWordsSources) {}

  async said(
    id: SessionId,
    { strict = false, typed = false }: { readonly strict?: boolean; readonly typed?: boolean } = {},
  ): Promise<readonly string[]> {
    const words: string[] = [];
    try {
      for (const message of await this.sources.queue.list(id)) {
        const part = queuedByOwner(message, typed);
        if (part !== null) words.push(part);
      }
    } catch (error) {
      if (strict) throw error;
      // an unreadable queue says nothing; the ledger and the turns below may still
    }
    /** The turns a send started: the ledger says who sent those, so their documents are not read for it. */
    const accounted = new Set<number>();
    try {
      for (const record of await this.sources.sends.list(id)) {
        if (record.turn !== undefined) accounted.add(record.turn);
        const part = sentByOwner(record, typed);
        if (part !== null) words.push(part);
      }
    } catch (error) {
      if (strict) throw error;
      // an unreadable ledger says nothing; every turn document below is then read on its own
    }
    try {
      const fromFerret = await this.startedByFerret(id, strict);
      // The typed reading counts turn one only when a person's own start is proved; Board's reading keeps what it always did.
      const firstIsNobodys = fromFerret || (typed && !(await this.startedByPerson(id, strict)));
      // A copy's turn documents are the other ferret's, copied under the same numbers: none of them is typed here. What a person types in the
      // copy afterwards is a send of its own, read from the ledger (`accounted`) and the queue, never from a document.
      const inherited = typed && (await this.isCopy(id, strict));
      const documents = [...(await this.sources.turns.list(id, { strict }))].sort((a, b) => a.turn - b.turn);
      for (const document of documents) {
        if (accounted.has(document.turn) || inherited || (document.turn === 1 && firstIsNobodys)) continue;
        const part = ownerPart(document.by, (typed ? documentWords(document.text) : document.text).trimEnd(), typed);
        if (part !== null) words.push(part);
      }
    } catch (error) {
      if (strict) throw error;
      // no turns on disk
    }
    return [...new Set(words)];
  }

  private async startedByPerson(id: SessionId, strict: boolean): Promise<boolean> {
    try {
      return await this.sources.startedByPerson(id);
    } catch (error) {
      if (strict) throw error;
      return false;
    }
  }

  private async isCopy(id: SessionId, strict: boolean): Promise<boolean> {
    try {
      return await this.sources.isCopy(id);
    } catch (error) {
      if (strict) throw error;
      return true;
    }
  }

  private async startedByFerret(id: SessionId, strict: boolean): Promise<boolean> {
    try {
      return await this.sources.startedByFerret(id);
    } catch (error) {
      if (strict) throw error;
      return true;
    }
  }
}
