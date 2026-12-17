import { describe, expect, test } from 'bun:test';
import { boardTopicActivity } from '../../../daemon/adapters/topic-activity.ts';

const topic = { ferret: 'lead', id: 'A7' } as never;

describe('Board’s topic.activity provider', () => {
  test('asks for the topic by its key `<ferret>/<ask id>` and answers the count', async () => {
    const asked: unknown[][] = [];
    const activity = boardTopicActivity({
      read: (async (_sql: string, params: unknown[]) => {
        asked.push(params);
        return { ok: true, value: [{ n: 3 }] };
      }) as never,
    });
    expect(await activity.runningOn(topic)).toBe(3);
    expect(asked).toEqual([['lead/A7']]);
  });

  test('a topic with no row counted has nothing running', async () => {
    expect(await boardTopicActivity({ read: (async () => ({ ok: true, value: [] })) as never }).runningOn(topic)).toBe(
      0,
    );
  });

  test('a read that fails throws, so Asks keeps the topic', async () => {
    const failing = boardTopicActivity({ read: (async () => ({ ok: false, error: { kind: 'timeout' } })) as never });
    await expect(failing.runningOn(topic)).rejects.toThrow('could not count the tasks on A7: timeout');
  });
});
