import { describe, expect, test } from 'bun:test';
import { boardTopicActivity } from '../../../daemon/adapters/topic-activity.ts';

describe('Board’s topic.activity provider', () => {
  test('asks for the topic by its ask id alone and answers the count', async () => {
    const asked: unknown[][] = [];
    const activity = boardTopicActivity({
      read: (async (_sql: string, params: unknown[]) => {
        asked.push(params);
        return { ok: true, value: [{ n: 3 }] };
      }) as never,
    });
    expect(await activity.runningOn('A7')).toBe(3);
    expect(asked).toEqual([['A7', '[]']]);
  });

  test('hands the active watches to the count as one JSON list', async () => {
    const asked: unknown[][] = [];
    const activity = boardTopicActivity({
      read: (async (_sql: string, params: unknown[]) => {
        asked.push(params);
        return { ok: true, value: [{ n: 1 }] };
      }) as never,
    });
    expect(await activity.runningOn('A7', ['F1', 'F9'])).toBe(1);
    expect(asked).toEqual([['A7', '["F1","F9"]']]);
  });

  test('a topic with no row counted has nothing running', async () => {
    expect(await boardTopicActivity({ read: (async () => ({ ok: true, value: [] })) as never }).runningOn('A7')).toBe(
      0,
    );
  });

  test('a read that fails throws, so Asks keeps the topic', async () => {
    const failing = boardTopicActivity({ read: (async () => ({ ok: false, error: { kind: 'timeout' } })) as never });
    await expect(failing.runningOn('A7')).rejects.toThrow('could not count the tasks on A7: timeout');
  });
});
