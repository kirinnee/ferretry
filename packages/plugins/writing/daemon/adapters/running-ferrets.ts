import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { PromptAnnouncerPort } from '../lib/announcer.ts';

/**
 * How a changed prompt reaches the ferrets that are running: the same way a switched passive-learning setting does
 * (docs/launch-settings.md, Live) — a queued message that does not interrupt, read at the ferret's next turn. A
 * STOPPED ferret is skipped: a send would revive it, and it reads the prompt at its next launch anyway.
 */
export class RunningFerrets implements PromptAnnouncerPort {
  constructor(
    private readonly ferrets: Pick<FerretsApi, 'list'>,
    private readonly conversation: Pick<ConversationApi, 'send'>,
  ) {}

  async running(): Promise<readonly string[]> {
    return (await this.ferrets.list({ live: true })).map(ferret => ferret.id);
  }

  async tell(ferretId: string, message: string): Promise<void> {
    const sent = await this.conversation.send(ferretId as FerretId, { kind: 'owner', feature: 'Writing' }, { message });
    if (!sent.ok) throw new Error(sent.error.message);
  }
}
