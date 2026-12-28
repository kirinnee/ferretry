import { describe, expect, it } from 'bun:test';
import { fewAtOnce } from '../../../app/lib/few-at-once.ts';

describe('fewAtOnce', () => {
  it('runs at most `limit` at once, in the order asked, and every answer arrives', async () => {
    const run = fewAtOnce(2);
    let live = 0;
    let most = 0;
    const order: number[] = [];
    const gates: (() => void)[] = [];
    const jobs = [0, 1, 2, 3, 4].map(n =>
      run(
        () =>
          new Promise<number>(resolve => {
            live += 1;
            most = Math.max(most, live);
            order.push(n);
            gates.push(() => {
              live -= 1;
              resolve(n);
            });
          }),
      ),
    );
    expect(order).toEqual([0, 1]);
    while (gates.length > 0) {
      gates.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3, 4]);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(most).toBe(2);
  });

  it('a failure frees its place and a work that throws at once does not stall the rest', async () => {
    const run = fewAtOnce(1);
    const failed = run(() => Promise.reject(new Error('no')));
    const thrown = run(() => {
      throw new Error('sync');
    });
    const fine = run(async () => 7);
    const [first, second, third] = await Promise.allSettled([failed, thrown, fine]);
    expect([first.status, second.status, third.status]).toEqual(['rejected', 'rejected', 'fulfilled']);
    expect(third.status === 'fulfilled' && third.value).toBe(7);
  });

  it('a work whose signal ends while it waits is never started; one that already ended is refused at once; one that runs is let finish', async () => {
    const run = fewAtOnce(1);
    const started: string[] = [];
    let finish: (() => void) | undefined;
    const left = new AbortController();
    const first = run(() => {
      started.push('first');
      return new Promise<string>(resolve => {
        finish = () => resolve('done');
      });
    }, left.signal);
    const second = run(async () => void started.push('second'), left.signal);
    const third = run(async () => void started.push('third'));
    left.abort(new Error('left'));
    expect(await second.catch((cause: Error) => cause.message)).toBe('left');
    expect(await run(async () => void started.push('fourth'), left.signal).catch((cause: Error) => cause.message)).toBe(
      'left',
    );
    finish?.();
    expect(await first).toBe('done');
    await third;
    expect(started).toEqual(['first', 'third']);
  });
});
