import { type FerretsApi, type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { createHash } from 'node:crypto';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import {
  type BoardAlertPorts,
  type FerretTranscriptTail,
  type HelperDirectory,
  nudgeTarget,
  type TranscriptTailResult,
} from '../lib/board/index.ts';

/**
 * Talking to a ferret: typing into its turn (or resuming it), reading its transcript. That is Conversation's, which
 * Board `uses` (optional, lead decision D2 #12); with Conversation off every message Board owes a ferret is HELD with a
 * warning — said in the log, never typed, and never pretended delivered (today's "held with a warning").
 */
interface FerretMessenger {
  /** Sends one message to one ferret as the ordinary send path would; the same `key` twice is one message. */
  send(ferret: string, message: string, key: string): Promise<void>;
  /** How the ferret takes messages; `undefined` when it cannot be read. */
  mode: BoardAlertPorts['mode'];
  /** The newest transcript events of a ferret. */
  tail: FerretTranscriptTail['tail'];
}

/** A message in a ferret's queue, as Conversation lists it. */
type QueuedMessage = Awaited<ReturnType<ConversationApi['queue']>>['messages'][number];

/** The longest send id Conversation takes, and the characters its files and ids allow. */
const SEND_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

/**
 * The send id of one board message: the key itself when Conversation takes it as an id, else a name made of its digest.
 * The same key is always the same id, which is all "the same message twice is one message" asks of it: a done message's
 * key names every card in it, and could be longer than an id may be.
 */
export const sendIdOf = (key: string): string =>
  SEND_ID.test(key) ? key : `board-${createHash('sha256').update(key).digest('hex').slice(0, 48)}`;

/**
 * The send id of a task's REMINDER: `board-reminder:<task>:<fresh>`. The prefix is the task's one key — every reminder
 * about it starts with it — and the tail is fresh per reminder, so a reminder after one was delivered is a new message
 * (the same id twice would be the first one again). Only a message whose id starts this way is ever replaced or taken back.
 */
export const reminderPrefix = (task: string): string => `board-reminder:${task}:`;

/** The send id of a new reminder: the task's prefix and `fresh`, cut to characters and a length an id may have (the prefix must survive). */
const reminderSendId = (task: string, fresh: string): string =>
  `${reminderPrefix(task)}${fresh.replace(/[^A-Za-z0-9._-]/gu, '')}`.slice(0, 128);

/**
 * Board's messages through Conversation's ordinary send path, as the owner's (the board's alert and nudge send). A helper is never the recipient: its lead is (`nudgeTarget`). Read late (`current`), so
 * Conversation turned on or off is followed without a restart.
 *
 * The key is the send's id (`SendRequest.sendId`), so "the same key twice is one message" holds across daemon runs: the
 * queue and Conversation's send ledger keep it, and nothing is remembered here. The transcript tail carries the tool
 * calls and results (`transcriptEvents`), so the checks that read a turn's tool calls (a PR a ferret opened, the turn-end
 * check) see them.
 *
 * GAP (Conversation's contract): a held-back alert is not journalled on the ferret (no journal write), only logged.
 */
export class ConversationMessages implements FerretMessenger {
  constructor(
    private readonly conversation: () => ConversationApi | undefined,
    private readonly ferrets: Pick<FerretsApi, 'get'>,
    private readonly helpers: HelperDirectory,
    private readonly diagnostics: { warn(message: string): void },
  ) {}

  /** The ordinary send of one board message (an alert, a nudge), keyed so it is typed once. Held when Conversation is off. */
  async send(ferret: string, message: string, key: string): Promise<void> {
    const conversation = this.conversation();
    if (conversation === undefined) return this.held(ferret, message);
    const to = FerretIdSchema.safeParse(await nudgeTarget(this.helpers, ferret));
    if (!to.success) return;
    try {
      const sent = await conversation.send(
        to.data,
        { kind: 'owner', feature: 'Board' },
        { message, sendId: sendIdOf(key) },
      );
      if (!sent.ok) this.diagnostics.warn(`a board message for ${to.data} was refused: ${sent.error.message}`);
    } catch (error) {
      this.diagnostics.warn(`a board message for ${to.data} was not sent: ${errorText(error)}`);
    }
  }

  /**
   * A task's reminder, keyed by the task: when one is still WAITING in the recipient's queue its text is replaced and nothing
   * new is queued, so a stuck ferret holds at most one. One already typed, being typed or delivered is never touched, and
   * the new reminder goes behind it as an ordinary message. Replace is read-then-edit, not atomic: an old reminder delivered
   * between the two makes the edit refuse, and that is a MISSED reminder, never a second (nothing new is queued then).
   * `fresh` makes the new send id unique.
   */
  async remind(ferret: string, message: string, task: string, fresh: string): Promise<void> {
    const conversation = this.conversation();
    if (conversation === undefined) return this.held(ferret, message);
    const to = FerretIdSchema.safeParse(await nudgeTarget(this.helpers, ferret));
    if (!to.success) return;
    try {
      const waiting = await this.waiting(conversation, to.data, task);
      const [newest] = waiting.slice(-1);
      for (const old of waiting.slice(0, -1)) await conversation.cancelQueued(to.data, old.id);
      if (newest !== undefined) {
        if (newest.text === message) return;
        const edited = await conversation.editQueued(to.data, newest.id, { text: message });
        // The old one left the queue between the read and the edit (typed or delivered): it WAS the reminder, so a second
        // would repeat it. A missed reminder is acceptable; the next sweep's goes behind it as an ordinary message.
        if (!edited.ok && edited.error.code !== 'not_waiting' && edited.error.code !== 'not_found')
          this.diagnostics.warn(`a board reminder for ${to.data} was not edited: ${edited.error.message}`);
        return;
      }
      const sent = await conversation.send(
        to.data,
        { kind: 'owner', feature: 'Board' },
        { message, sendId: reminderSendId(task, fresh) },
      );
      if (!sent.ok) this.diagnostics.warn(`a board reminder for ${to.data} was refused: ${sent.error.message}`);
    } catch (error) {
      this.diagnostics.warn(`a board reminder for ${to.data} was not sent: ${errorText(error)}`);
    }
  }

  /**
   * Takes back the task's reminder that is still WAITING in the recipient's queue (its task merged or closed). Nothing
   * else is touched: not a delivered reminder, not any message that is not a reminder about this task. A message that
   * left the queue between the read and the cancel is refused by the queue and counts as delivered. Rejects only when the
   * queue could not be read or a cancel failed for another reason.
   */
  async withdraw(ferret: string, task: string): Promise<void> {
    const conversation = this.conversation();
    if (conversation === undefined) return;
    const to = FerretIdSchema.safeParse(await nudgeTarget(this.helpers, ferret));
    if (!to.success) return;
    for (const old of await this.waiting(conversation, to.data, task)) {
      const cancelled = await conversation.cancelQueued(to.data, old.id);
      if (!cancelled.ok && cancelled.error.code !== 'not_waiting' && cancelled.error.code !== 'not_found')
        throw new Error(cancelled.error.message);
    }
  }

  /** The task's reminders still waiting in a queue, oldest first. */
  private async waiting(conversation: ConversationApi, to: FerretId, task: string): Promise<readonly QueuedMessage[]> {
    const prefix = reminderPrefix(task);
    const queue = await conversation.queue(to);
    return queue.messages.filter(entry => entry.state === 'queued' && entry.id.startsWith(prefix));
  }

  /** A board alert held back from an interactive ferret: logged (GAP: Conversation offers no journal write). */
  async withheld(ferret: string, message: string): Promise<void> {
    this.diagnostics.warn(`a board alert for ${ferret} was held back (the ferret is interactive): ${message}`);
  }

  async mode(ferret: string): Promise<'auto' | 'interactive' | undefined> {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return undefined;
    return (await this.ferrets.get(id.data))?.mode;
  }

  async tail(ferret: string, limit: number): Promise<TranscriptTailResult> {
    const conversation = this.conversation();
    const id = FerretIdSchema.safeParse(ferret);
    if (conversation === undefined || !id.success) return { kind: 'unresolved' };
    try {
      const page = await conversation.transcriptEvents(id.data, { limit });
      if (!page.ok) return page.error.code === 'not_found' ? { kind: 'unresolved' } : { kind: 'unreadable' };
      return { kind: 'read', events: page.value.events };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  async stamp(ferret: string): Promise<string | undefined> {
    const id = FerretIdSchema.safeParse(ferret);
    if (!id.success) return undefined;
    return await this.conversation()
      ?.transcriptStamp?.(id.data)
      .catch(() => undefined);
  }

  private held(ferret: string, message: string): void {
    this.diagnostics.warn(
      `a board message for ${ferret} was held: Conversation is off on this daemon, so it was not typed: ${message}`,
    );
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
