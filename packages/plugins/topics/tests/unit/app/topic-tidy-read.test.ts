import { describe, expect, test } from 'bun:test';
import type { TopicCall } from '../../../contract/index.ts';
import { readTidyLines } from '../../../app/lib/topic-list.ts';

/** What the closed foot reads of what ferrets tidied up: live lines of topics only, and a read that fails is no line (the foot stands without it). */
const line = (over: object) => ({
  id: 1,
  ask: 'A1',
  title: 'Garden plans',
  kind: 'closed',
  what: 'topic',
  byName: 'Zeus',
  at: '2026-12-29T09:00:00.000Z',
  until: '2027-01-28T09:00:00.000Z',
  live: true,
  ...over,
});
const client = (answer: () => Promise<unknown>): TopicCall => ({ call: answer }) as unknown as TopicCall;

describe('the lines of the closed foot', () => {
  test('only the live lines of topics are kept', async () => {
    const lines = await readTidyLines(
      client(async () => ({
        lines: [
          line({}),
          line({ ask: 'A2', live: false }),
          line({ ask: 'A3', what: 'item' }),
          line({ ask: 'A4', kind: 'deleted' }),
        ],
      })),
    );
    expect(lines.map(each => each.ask)).toEqual(['A1', 'A4']);
  });

  test('a read that fails, or an answer that is no lines, is no line at all', async () => {
    expect(await readTidyLines(client(async () => Promise.reject(new Error('down'))))).toEqual([]);
    expect(await readTidyLines(client(async () => ({ lines: 'many' })))).toEqual([]);
  });
});
