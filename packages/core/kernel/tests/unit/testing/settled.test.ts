import { describe, expect, test } from 'bun:test';
import { settled } from '../../../testing/settled.ts';

describe('settled', () => {
  test('hands a rejection back as a promise that is already rejected, without throwing at the await', async () => {
    const failing = (async () => {
      await Bun.sleep(1);
      throw new Error('boom');
    })();
    const box = await settled(failing);
    expect(box.promise).toBe(failing);
    await expect(box.promise).rejects.toThrow('boom');
  });

  test('hands a value back as a promise that is already resolved', async () => {
    const box = await settled(Bun.sleep(1).then(() => 7));
    await expect(box.promise).resolves.toBe(7);
  });

  test('waits for the promise before it returns', async () => {
    let done = false;
    const slow = Bun.sleep(5).then(() => {
      done = true;
    });
    await settled(slow);
    expect(done).toBe(true);
  });
});
