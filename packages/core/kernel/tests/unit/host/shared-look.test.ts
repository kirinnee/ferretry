import { describe, expect, test } from 'bun:test';
import { sharedLook } from '../../../host/shared-look.ts';

/** Looks the test ends by hand; each answers its number. */
function byHand() {
  const ends: { answer: () => void; fail: () => void }[] = [];
  const ask = sharedLook(
    () =>
      new Promise<number>((resolve, reject) => {
        const number = ends.length + 1;
        ends.push({ answer: () => resolve(number), fail: () => reject(new Error(`look ${String(number)}`)) });
      }),
  );
  return { ask, ends };
}
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

describe('one look shared by those who asked before it began', () => {
  test('who asks while a look runs gets the next one, and all of them the same', async () => {
    const { ask, ends } = byHand();
    const first = ask();
    const during = [ask(), ask(), ask()];
    await settle();
    expect(ends).toHaveLength(1);

    ends[0]?.answer();
    expect(await first).toBe(1);
    await settle();
    expect(ends).toHaveLength(2);
    const late = ask();
    ends[1]?.answer();
    expect(await Promise.all(during)).toEqual([2, 2, 2]);
    await settle();
    ends[2]?.answer();
    expect(await late).toBe(3);
  }, 2_000);

  test('nothing is kept: a question after the last look has ended looks again', async () => {
    const { ask, ends } = byHand();
    const first = ask();
    ends[0]?.answer();
    await first;
    await settle();

    const second = ask();
    ends[1]?.answer();
    expect(await second).toBe(2);
  }, 2_000);

  test('a look that failed fails for its own askers only', async () => {
    const { ask, ends } = byHand();
    const first = ask();
    const second = ask();
    ends[0]?.fail();
    await expect(first).rejects.toThrow('look 1');
    await settle();
    ends[1]?.answer();
    expect(await second).toBe(2);
  }, 2_000);

  test('no answer is older than its question, however the questions fall', async () => {
    let now = 0;
    const ask = sharedLook(async () => {
      const began = ++now;
      for (let turn = 0; turn < began % 4; turn += 1) await Promise.resolve();
      return began;
    });
    const older: number[] = [];
    let looks = 0;
    await Promise.all(
      Array.from({ length: 16 }, async (_, lane) => {
        for (let turn = 0; turn < 50; turn += 1) {
          const asked = ++now;
          const began = await ask();
          looks = Math.max(looks, began);
          if (began <= asked) older.push(asked);
          for (let pause = 0; pause < (lane * 7 + turn) % 5; pause += 1) await Promise.resolve();
        }
      }),
    );
    expect(older).toEqual([]);
    expect(looks).toBeGreaterThan(0);
  }, 5_000);
});
