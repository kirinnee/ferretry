import { type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Task } from '../../contract/index.ts';
import { ownerWordsMatch } from '../lib/board/index.ts';

type Ledger = Pick<ConversationApi, 'sends' | 'ownerWords'>;
type Sent = Awaited<ReturnType<ConversationApi['sends']>>['sends'][number];

/** The most pages of a ferret's send ledger that are read. */
const MAX_PAGES = 50;

/** Ferretry's own message: the ledger says so, or its send id is one of the Board's (they all start with `board`). */
const isFerretrys = (sent: Sent): boolean =>
  sent.senderKind === 'daemon' || sent.by?.kind === 'ferretry' || sent.sendId.startsWith('board');

/**
 * WHO WROTE WHAT A FERRET READ, from Conversation's send ledger: the daemon's own record of every message, with its sender and its
 * time. Read late, so Conversation turned on or off is followed without a restart.
 */
export class ConversationLedger {
  constructor(private readonly conversation: () => Ledger | undefined) {}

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

  /** Whether a message of Ferretry's own (a notice, a reminder) opened the turn, and not a person or a ferret. */
  async openedByFerretry(ferret: string, opener: string): Promise<boolean> {
    const id = FerretIdSchema.safeParse(ferret);
    const conversation = this.conversation();
    if (!id.success || conversation === undefined || opener.trim() === '') return false;
    return (await this.sends(conversation, id.data)).some(
      sent => sent.message.trim() !== '' && isFerretrys(sent) && opener.includes(sent.message.trim()),
    );
  }

  /**
   * What the OWNER wrote to this ferret about this task: his messages since the task was made, and the one it was made from. A
   * ferret's message and a notice are never among them. Throws when it cannot be read: that is no "he said nothing".
   */
  async ownerOn(ferret: string, task: Task): Promise<readonly string[]> {
    const id = FerretIdSchema.parse(ferret);
    const conversation = this.conversation();
    if (conversation === undefined) throw new Error('Conversation is off, so what the owner said cannot be read');
    const [said, sends] = await Promise.all([
      conversation.ownerWords(id, { strict: true }),
      this.sends(conversation, id),
    ]);
    if (!said.ok) throw new Error(said.error.message);
    const notices = sends.filter(isFerretrys).map(sent => sent.message);
    const since = Date.parse(task.createdAt);
    const later = sends.filter(sent => !isFerretrys(sent) && Date.parse(sent.acceptedAt) >= since);
    return said.value.words.filter(
      words =>
        !notices.some(notice => notice.includes(words)) &&
        (later.some(sent => sent.message.includes(words)) || ownerWordsMatch(task.ask.text, [words])),
    );
  }
}
