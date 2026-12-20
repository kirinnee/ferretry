import { describe, expect, test } from 'bun:test';
import { BoardUnavailableError, readAtOneRevision } from '../../../daemon/lib/board/index.ts';

describe('reads that must describe one moment', () => {
  test('answers a read the change counter did not move across, after looking at it twice', async () => {
    const looked: number[] = [];

    const answer = await readAtOneRevision(
      async () => (looked.push(1), 7),
      async () => 'rows',
      'the roster',
    );

    expect(answer).toBe('rows');
    expect(looked).toHaveLength(2);
  });

  test('reads again when the counter moved, and answers the read that held still', async () => {
    const counter = [1, 2, 3, 3];
    let reads = 0;

    const answer = await readAtOneRevision(
      async () => counter.shift() ?? 0,
      async () => ++reads,
      'the roster',
    );

    expect(answer).toBe(2);
  });

  test('refuses a board that never holds still, saying what it was reading', async () => {
    let counter = 0;
    let reads = 0;

    const refused = await readAtOneRevision(
      async () => ++counter,
      async () => ++reads,
      'the roster',
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(BoardUnavailableError);
    expect((refused as BoardUnavailableError).detail).toBe('the roster kept changing while it was read');
    expect(reads).toBe(3);
  });
});
