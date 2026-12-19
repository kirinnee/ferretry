import { type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { AskRef } from '../../contract/index.ts';
import type { SpecTopics, TopicFields } from '../lib/work/spec-service.ts';

/**
 * A topic's owner-written fields (his word on how it runs, and the suggestions he pinned), read from Asks, which owns the topic.
 * A read that fails, a topic that is gone or a build with no topics answers `undefined`: no word, no pins, which is the
 * direction that asks the owner (`autonomy` defaults to `ask`).
 */
export class AsksSpecTopics implements SpecTopics {
  constructor(private readonly asks: Pick<AsksApiV2, 'topicFields'>) {}

  async fieldsOf(topic: AskRef): Promise<TopicFields | undefined> {
    const id = AskIdSchema.safeParse(topic.id);
    if (!id.success) return undefined;
    try {
      const found = await this.asks.topicFields?.(id.data);
      return found === undefined ? undefined : { autonomy: found.autonomy, pinned: found.pinned };
    } catch {
      return undefined;
    }
  }
}
