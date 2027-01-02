import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { carriedNoteId, type ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PromptAnnouncerPort } from '../lib/announcer.ts';

/**
 * How a changed prompt reaches the ferrets that are running: as a NOTE under the next message each one gets anyway
 * (`{ kind: 'agenda', delivery: 'with-next' }`, docs/message-delivery.md), the way a reworded rule or a switched
 * mode does. It is no turn: an idle ferret is not woken and a working one is not interrupted, and the ferret reads
 * `fy writing` before its next write. A STOPPED ferret is left nothing: it is not on the list, and it reads the prompt
 * at its next launch anyway.
 */
export class RunningFerrets implements PromptAnnouncerPort {
  constructor(
    private readonly ferrets: Pick<FerretsApi, 'list'>,
    private readonly conversation: Pick<ConversationApi, 'send'>,
    /** A new id for each note: the same sentence a second time is a second note, and one id is one message. */
    private readonly newId: () => string,
  ) {}

  async running(): Promise<readonly string[]> {
    return (await this.ferrets.list({ live: true })).map(ferret => ferret.id);
  }

  async tell(ferretId: string, message: string): Promise<void> {
    const sent = await this.conversation.send(
      ferretId as FerretId,
      { kind: 'agenda', delivery: 'with-next' },
      { message, sendId: carriedNoteId(`writing-${ferretId}`, this.newId()) },
    );
    if (!sent.ok) throw new Error(sent.error.message);
  }
}
