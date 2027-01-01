import { describe, expect, test } from 'bun:test';
import { AsksSpecTopics } from '../../../daemon/adapters/spec-topics.ts';

const topics = (topicsOnFor?: (ferret: string) => Promise<boolean>) =>
  new AsksSpecTopics({
    topicFields: async () => ({ autonomy: 'own', pinned: [], title: 'A topic' }),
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

describe('what the owner SAID on a topic, as a plan reads it', () => {
  const said = async (over: object) =>
    await new AsksSpecTopics({
      topicFields: async () => ({ autonomy: 'ask', pinned: [], title: 'A topic' }),
      readTopic: async (id: string) => ({ state: 'open', topic: id === 'A4' ? { autonomy: 'ask' } : {} }),
      ...over,
    } as never).fieldsOf(TOPIC);

  test('only the stored word of an open topic counts, at the end of its joins', async () => {
    // The "ask" of the read is the default there: nobody said it.
    expect(await said({})).toEqual({ title: 'A topic', autonomy: 'ask', pinned: [] });
    expect((await said({ topicEnd: async () => 'A4' }))?.saidAsk).toBe(true);
    const closed = {
      topicEnd: async () => 'A4',
      readTopic: async () => ({ state: 'archived', topic: { autonomy: 'ask' } }),
    };
    expect((await said(closed))?.saidAsk).toBeUndefined();
    expect((await said({ readTopic: undefined }))?.saidAsk).toBeUndefined();
  });

  test('a topic that cannot be read says so; one that is gone, or a word that is no topic number, is none', async () => {
    const away = async () => Promise.reject(new Error('down'));
    expect(await said({ readTopic: away })).toEqual({ autonomy: undefined, pinned: [], unread: true });
    expect(await said({ topicFields: async () => undefined })).toBeUndefined();
    expect(await topics().fieldsOf({ id: 'not-a-topic' } as never)).toBeUndefined();
  });
});
