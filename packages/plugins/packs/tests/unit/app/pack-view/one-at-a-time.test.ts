import { describe, expect, it } from 'bun:test';
import { oneAtATime } from '../../../../app/lib/one-at-a-time.ts';

describe('oneAtATime', () => {
  it('settles a failure as a result, and still runs the next request', async () => {
    const ask = oneAtATime();
    const failed = await ask(
      () => Promise.reject(new Error('down')),
      () => false,
    );
    expect(failed?.ok).toBe(false);
    const worked = await ask(
      async () => 7,
      () => false,
    );
    expect(worked).toEqual({ ok: true, value: 7 });
  });
  it('starts nothing for a run abandoned while it waited', async () => {
    const ask = oneAtATime();
    let release: () => void = () => {};
    const first = ask(
      () =>
        new Promise<number>(done => {
          release = () => done(1);
        }),
      () => false,
    );
    let started = 0;
    const abandoned = ask(
      async () => {
        started += 1;
        return 2;
      },
      () => true,
    );
    await new Promise<void>(done => setTimeout(done, 0));
    release();
    await first;
    expect(await abandoned).toBeUndefined();
    expect(started).toBe(0);
  });
});
