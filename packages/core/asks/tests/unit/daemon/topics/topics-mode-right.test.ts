import { describe, expect, test } from 'bun:test';
import { TopicFieldsService } from '../../../../daemon/lib/topics/fields.ts';

const service = (topicsOn: ((ferret: string) => Promise<boolean>) | undefined, lead: string | null = 'f1') =>
  new TopicFieldsService({
    store: {} as never,
    topics: {
      readTopic: async () =>
        ({
          state: 'open',
          ...(lead === null ? {} : { lead }),
          topic: { autonomy: 'own', pinned: [], title: 'A topic' },
        }) as never,
    },
    asks: {} as never,
    clock: { now: () => '2026-12-26T20:00:00.000Z' },
    publish: { changed: () => undefined },
    ...(topicsOn === undefined ? {} : { topicsOn }),
  });

describe('a stored "own" right and the topics switch of the topic’s lead', () => {
  test('on: the right is "own"; off: it is read as "ask"; on again: "own"', async () => {
    let on = true;
    const fields = service(async () => on);
    expect((await fields.topicFields('A1' as never))?.autonomy).toBe('own');
    on = false;
    expect((await fields.topicFields('A1' as never))?.autonomy).toBe('ask');
    on = true;
    expect((await fields.topicFields('A1' as never))?.autonomy).toBe('own');
  });

  test('a switch that cannot be read shuts the right here', async () => {
    const fields = service(async () => {
      throw new Error('damaged');
    });
    expect((await fields.topicFields('A1' as never))?.autonomy).toBe('ask');
  });

  test('nobody asked (no Topics plugin) or no lead: the stored right stands', async () => {
    expect((await service(undefined).topicFields('A1' as never))?.autonomy).toBe('own');
    expect((await service(async () => false, null).topicFields('A1' as never))?.autonomy).toBe('own');
  });
});
