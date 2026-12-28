import { describe, expect, test } from 'bun:test';
import { inBatches } from '../../daemon/lib/pace.ts';

describe('reading a list a few at a time', () => {
  test('never more than the size at once, and the order and the answers are those of a plain map', async () => {
    let now = 0;
    let most = 0;
    const items = Array.from({ length: 40 }, (_, at) => at);
    const answers = await inBatches(items, 6, async item => {
      now += 1;
      most = Math.max(most, now);
      await new Promise(done => setTimeout(done, 1));
      now -= 1;
      return item * 2;
    });
    expect(most).toBeLessThanOrEqual(6);
    expect(answers).toEqual(items.map(item => item * 2));
    expect(await inBatches([], 6, async () => 1)).toEqual([]);
  });
});
