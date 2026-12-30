/**
 * THE OWNER'S WORD ON HOW A TOPIC RUNS, as a press on its page writes it: the whole topic as it stands now with that one field changed
 * (`PUT /v1/topics/:id`, which has no smaller write). The daemon decides who may; nothing of it is decided here.
 */
import { TOPIC_OWNER_WRITE_HEADER, type TopicReadView } from '@ferretry/core-asks/contract/v2';
import { readTopic, type TopicWriteCall } from '../../contract/index.ts';
import type { TopicClient } from './topic-runtime.ts';

export type TopicWord = 'own' | 'ask';

/** How often a topic that was rewritten between the read and the write is read again. */
const TRIES = 3;

const isMoved = (error: unknown): boolean => (error as { status?: unknown } | null)?.status === 409;

/** Writes the word, over whatever else a ferret or another device wrote meanwhile: none of that is lost. Gives the topic as it was read for the write. */
export async function writeTopicWord(client: TopicClient, id: string, word: TopicWord): Promise<TopicReadView> {
  for (let left = TRIES - 1; ; left -= 1) {
    const read = await readTopic(client, id);
    try {
      await (client as unknown as TopicWriteCall).call('PUT /v1/topics/:id', {
        params: { id },
        body: { etag: read.etag, topic: { ...read.topic, autonomy: word } },
        headers: { 'x-fy-request-id': crypto.randomUUID(), [TOPIC_OWNER_WRITE_HEADER]: '1' },
      });
      return read;
    } catch (error) {
      if (left === 0 || !isMoved(error)) throw error;
    }
  }
}
