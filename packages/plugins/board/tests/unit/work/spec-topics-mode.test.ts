import { describe, expect, test } from 'bun:test';
import { AsksSpecTopics } from '../../../daemon/adapters/spec-topics.ts';

const topics = (topicsOnFor?: (ferret: string) => Promise<boolean>) =>
  new AsksSpecTopics({
    topicFields: async () => ({ autonomy: 'own', pinned: [], title: 'A topic' }),
    standingTopic: undefined,
    ...(topicsOnFor === undefined ? {} : { topicsOnFor }),
  } as never);
const TOPIC = { id: 'A1' } as never;

describe('the word on a topic as a plan reads it, by the ferret that sends the plan', () => {
  test('on: own; off: ask; unreadable: ask; on again: own; nobody named: the stored word', async () => {
    let on = true;
    const read = topics(async () => on);
    expect((await read.fieldsOf(TOPIC, ['lead-1']))?.autonomy).toBe('own');
    on = false;
    expect((await read.fieldsOf(TOPIC, ['lead-1']))?.autonomy).toBe('ask');
    on = true;
    expect((await read.fieldsOf(TOPIC, ['lead-1']))?.autonomy).toBe('own');
    // The part is held by a helper whose Topics are off, the lead's are on: one off is enough.
    expect((await topics(async id => id !== 'helper-1').fieldsOf(TOPIC, ['lead-1', 'helper-1']))?.autonomy).toBe('ask');
    expect((await topics(async () => false).fieldsOf(TOPIC))?.autonomy).toBe('own');
    const broken = topics(async () => {
      throw new Error('down');
    });
    expect((await broken.fieldsOf(TOPIC, ['lead-1']))?.autonomy).toBe('ask');
  });
});
