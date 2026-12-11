import { describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, AskAnswerV2 } from '@ferretry/core-asks/contract/v2';
import { AnswerFeed } from '../../../daemon/questions/adapters/answer-feed.ts';

/**
 * The conversation's answers-feed drain: wake-ups that arrive while a pass runs are one pass and ONE more after it, and
 * each owed answer is typed once, in order, after the durable cursor.
 */

const KEY = 'conversation.question:q1';
const answer = (sequence: number, key = KEY): AskAnswerV2 =>
  ({
    answerId: `an_${String(sequence).padStart(24, '0')}`,
    sequence,
    ask: `A${String(sequence)}`,
    by: 'host',
    answer: { effect: 'choose', choice: 'Yes' },
    at: '2026-12-10T00:00:00.000Z',
    raiseKey: key,
  }) as unknown as AskAnswerV2;

describe('conversation AnswerFeed', () => {
  test('a wake-up during a pass is folded into one more pass, and each answer is applied once', async () => {
    const owed = [answer(1), answer(2)];
    let reads = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const applied: string[] = [];
    let cursor: string | undefined;
    const feed = new AnswerFeed(
      {
        answers: async (_filter, after) => {
          reads += 1;
          if (reads === 1) await gate;
          const rows = after === undefined ? owed : [];
          return { rows, next: null } as never;
        },
      },
      {
        read: async () => cursor,
        write: async next => {
          cursor = next;
        },
      },
      async (each: ApplyingAnswer) => {
        applied.push(each.answerId);
        return 'applied';
      },
      { info: () => undefined },
    );

    const first = feed.drain();
    const second = feed.drain();
    release();
    await Promise.all([first, second]);

    expect(applied).toEqual(owed.map(each => each.answerId));
    expect(reads).toBe(2);
    expect(cursor).toBeDefined();
  });
});
