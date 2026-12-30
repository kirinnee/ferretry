import { type AskId, type AsksApiV2, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import type { AskRef } from '../../contract/index.ts';
import type { SpecTopics, TopicFields } from '../lib/work/spec-service.ts';

/**
 * A topic's owner-written fields (his word on how it runs, and the suggestions he pinned), read from Asks, which owns the topic.
 * A topic that is gone or a build with no topics answers `undefined`: no word and no pins. A read that fails says so (`unread`).
 */
export class AsksSpecTopics implements SpecTopics {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'topicFields' | 'readTopic' | 'topicsOnFor' | 'topicEnd'>,
  ) {}

  async saidOn(topic: AskRef): Promise<TopicFields['autonomy']> {
    const id = AskIdSchema.safeParse(topic.id);
    return id.success ? (await this.asks.readTopic?.(id.data))?.topic.autonomy : undefined;
  }

  /** The word as it is stored on the open topic this one leads to: the owner's alone to write. */
  async #stored(topic: AskId): Promise<TopicFields['autonomy']> {
    const end = (await this.asks.topicEnd?.(topic)) ?? topic;
    const read = await this.asks.readTopic?.(end);
    return read?.state === 'open' ? read.topic.autonomy : undefined;
  }

  async fieldsOf(topic: AskRef, ferrets?: readonly string[]): Promise<TopicFields | undefined> {
    const id = AskIdSchema.safeParse(topic.id);
    if (!id.success) return undefined;
    try {
      const found = await this.asks.topicFields?.(id.data);
      if (found === undefined) return undefined;
      // The ferret that sends the plan has Topics off (or it cannot be read): the stored word reads as "ask", as with the plugin off.
      let shut = false;
      for (const ferret of ferrets ?? [])
        if (!((await this.asks.topicsOnFor?.(ferret).catch(() => false)) ?? true)) shut = true;
      return {
        title: found.title,
        autonomy: shut && found.autonomy === 'own' ? 'ask' : found.autonomy,
        ...((await this.#stored(id.data)) === 'ask' ? { saidAsk: true } : {}),
        pinned: found.pinned,
      };
    } catch {
      return { autonomy: undefined, pinned: [], unread: true };
    }
  }
}
