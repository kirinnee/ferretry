import { definePort } from '@ferretry/kernel/contract';
import type { Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { MailboxApi, MailboxCaller, MailboxRefusal } from '@ferretry/core-mailbox/contract';
import type { AnswerRequest, Question } from './wire-question.ts';
import type {
  AttachmentDownload,
  AttachmentUploadRequest,
  AttachmentView,
  RenderBody,
  RenderMeta,
  RenderSaveRequest,
  RenderSaveResponse,
} from './wire-media.ts';
import type { DraftEdit, DraftEditResult, DraftSlot, DraftSnapshot } from './wire-draft.ts';
import type { KeepRequest, KeepResult, LinkListing, LinkPreview, LinkQuery } from './wire-link.ts';
import type {
  MessagesTailOptions,
  OpenWork,
  PendingToolUse,
  OwnerWords,
  OwnerWordsOptions,
  TranscriptEventsOptions,
  TranscriptEventTail,
  TranscriptLogTail,
  TranscriptPage,
} from './wire-read.ts';
import type { WorkRelatedRequest, WorkRelatedResponse, WorkSearchQuery, WorkSearchResponse } from './wire-search.ts';
import type { ContextEventPage, ContextEventsOptions } from './wire-context-events.ts';
import type { CompactAtPatch, CompactAtPatchResult, FerretCompactAt } from './wire-compact.ts';

/** Why Conversation refused (the code is the route's `code`; `status` is its HTTP status). */
export type ConversationRefusal = MailboxRefusal;

/** Who is calling a write; the Mailbox's, because the send and the queue are its (see {@link MailboxCaller}). */
export type ConversationCaller = MailboxCaller;

/** One ferret that may still wait for a word of another one. */
export interface OwedReply {
  readonly from: string;
  /** Its callsign, as its newest letter carried it. */
  readonly name?: string;
  /** How many of its letters stand open. */
  readonly letters: number;
  readonly oldest: {
    readonly kind: 'blocker' | 'question' | 'action';
    readonly at: string;
    /** The first words of it. */
    readonly words: string;
  };
  readonly newestAt: string;
  /** A blocker or a question came only minutes before the last word to its sender, at this instant: that word may be the answer, or have crossed it. */
  readonly wroteAt?: string;
}

/**
 * Whom a ferret may owe a word. It can name too much and too little: nothing in Ferretry says "this answers that". `since`: the log goes further
 * back than was read, and this is the instant from which on it was.
 */
export interface OwedReplies {
  readonly owed: readonly OwedReply[];
  readonly since?: string;
}

/**
 * What other plugins and the app read and ask of Conversation (§2.3): messages, the queue, turns, questions,
 * attachments, renders, drafts, search and links. Warden, Usage and Lessons need only `currentTurn`. The send, the
 * queue, the send ledger and the composer draft are the Mailbox's ({@link MailboxApi}), carried here unchanged.
 */
export interface ConversationApi extends MailboxApi {
  /**
   * The ferrets whose letters came after a ferret's last word to them, the longest waiting first (the map it reads after a compaction). An `fyi` owes
   * nothing. `done`: per sender, the instant up to which the ferret said that nothing is owed. Reads two logs of its own, bounded. Additive.
   */
  owedReplies?(ferret: FerretId, done?: Readonly<Record<string, string>>): Promise<OwedReplies>;
  /** The id of the turn a ferret is in the middle of, if any. */
  currentTurn(ferret: FerretId): Promise<string | undefined>;

  // reading
  transcript(
    ferret: FerretId,
    options?: MessagesTailOptions & { readonly cursor?: string },
  ): Promise<Result<TranscriptPage, ConversationRefusal>>;
  /**
   * The newest events of the ferret's transcript: messages, the tool calls it made and their results, oldest first. What
   * Board reads to see what a turn did. Refuses `not_found` when no transcript can be proved to be the ferret's.
   */
  transcriptEvents(
    ferret: FerretId,
    options?: TranscriptEventsOptions,
  ): Promise<Result<TranscriptEventTail, ConversationRefusal>>;
  /**
   * The same newest events as ONE text, EVERY kind rendered as the operator's log reads it (today's
   * `operatorReads.logs`), masked inside one redaction read. What the Warden fingerprints to see that a transcript
   * grew, a long think or a usage line included. Optional (additive); refuses as `transcriptEvents` does.
   */
  transcriptLog?(
    ferret: FerretId,
    options?: TranscriptEventsOptions,
  ): Promise<Result<TranscriptLogTail, ConversationRefusal>>;
  /**
   * One opaque stamp of the ferret's proved transcript (its file token, size and mtime: one stat of the held handle, no
   * read, no path): it differs whenever the transcript was written to or replaced. `undefined` when no transcript is
   * proved or it cannot be statted. Optional (additive); lets a poller read the tail only when it moved.
   */
  transcriptStamp?(ferret: FerretId): Promise<string | undefined>;
  /**
   * The ONE shell tool call the ferret is waiting on (its Claude permission prompt), read from the tail of its own
   * transcript: id, tool and `command`, masked. `undefined` when none is waiting, when it cannot be told which one (two
   * waiting, or the waiting one is not the newest call) or when the transcript cannot be read. The Warden's alone
   * (`conversationFor`); the only way Warden reads a tool call's input, and never a whole tail. Optional (additive). A Codex PANE
   * ferret is answered too (by turn, for an `exec_command` call; `pendingToolUseIn`); a protocol ferret is not read from here.
   */
  pendingToolUse?(ferret: FerretId): Promise<PendingToolUse | undefined>;
  /**
   * Whether the ferret, at rest, still has work of its OWN open that a restart would kill (a command it left running in the
   * background with no end reported, a helper agent, a monitor, a timer, any tool whose shape is not known to leave nothing
   * behind), read from its own transcript. `'none'` ONLY when the transcript proves it: it was read whole, the newest event is the
   * ferret's own answer (not a limit or error line, not somebody else's message) and every tool it called is known and answered;
   * everything else, and a transcript that cannot be read, is `'open'` or `undefined`. Optional (additive); an absent member
   * means the caller cannot know and keeps what it did before.
   */
  openWork?(ferret: FerretId): Promise<OpenWork | undefined>;
  /**
   * What the owner said to the ferret, turn by turn, as far as the records say who wrote each. Strict refuses when a
   * record cannot be read (`unreadable`), where the default answers with what it could.
   */
  ownerWords(ferret: FerretId, options?: OwnerWordsOptions): Promise<Result<OwnerWords, ConversationRefusal>>;
  /**
   * A transcript's events as numbers and short masked names, read forward from a byte a bounded page at a time: what Usage
   * folds into a ferret's per-turn context numbers. Optional (additive); refuses as `transcriptEvents` does, and with
   * `unsupported` when the harness offers no transcript bytes.
   */
  events?(ferret: FerretId, options?: ContextEventsOptions): Promise<Result<ContextEventPage, ConversationRefusal>>;

  // questions
  /** The question the ferret is waiting on, as the harness asked it; none when it asks nothing. */
  question(ferret: FerretId): Promise<Question | undefined>;
  answer(ferret: FerretId, request: AnswerRequest): Promise<Result<void, ConversationRefusal>>;

  // compaction
  compactAt(ferret: FerretId): Promise<FerretCompactAt | undefined>;
  setCompactAt(ferret: FerretId, patch: CompactAtPatch): Promise<Result<CompactAtPatchResult, ConversationRefusal>>;

  // attachments
  addAttachment(
    ferret: FerretId,
    upload: AttachmentUploadRequest,
  ): Promise<Result<AttachmentView, ConversationRefusal>>;
  attachment(ferret: FerretId, id: string): Promise<Result<AttachmentDownload, ConversationRefusal>>;
  unlockAttachment(
    ferret: FerretId,
    id: string,
    password: string,
  ): Promise<Result<AttachmentView, ConversationRefusal>>;
  relockAttachment(ferret: FerretId, id: string): Promise<Result<AttachmentView, ConversationRefusal>>;

  // renders
  saveRender(
    ferret: FerretId | undefined,
    request: RenderSaveRequest,
  ): Promise<Result<RenderSaveResponse, ConversationRefusal>>;
  renderMeta(id: string): Promise<RenderMeta | undefined>;
  render(id: string): Promise<RenderBody | undefined>;

  // drafts
  draft(ferret: FerretId, slot?: DraftSlot): Promise<DraftSnapshot>;
  editDraft(
    ferret: FerretId,
    slot: DraftSlot | undefined,
    edit: DraftEdit,
  ): Promise<Result<DraftEditResult, ConversationRefusal>>;

  // search
  searchWork(query: WorkSearchQuery): Promise<WorkSearchResponse>;
  related(request: WorkRelatedRequest): Promise<WorkRelatedResponse>;

  // links (§6.2)
  links(query: LinkQuery): Promise<LinkListing>;
  previewLink(harness: string, id: string): Promise<Result<LinkPreview, ConversationRefusal>>;
  keep(request: KeepRequest): Promise<KeepResult>;
}

export const ConversationPort = definePort<ConversationApi>('conversation');
