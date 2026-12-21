import { describe, expect, it } from 'bun:test';
import { shareInFlight } from '../../../daemon/lib/in-flight.ts';

describe('shareInFlight', () => {
  it('gives everyone who asks while a read runs that one read, and reads fresh afterwards', async () => {
    const share = shareInFlight<number>();
    let runs = 0;
    let release: (value: number) => void = () => {};
    const slow = () => {
      runs += 1;
      return new Promise<number>(done => {
        release = done;
      });
    };
    const first = share('pack', slow);
    const second = share('pack', slow);
    const other = share('another', async () => 9);
    expect(runs).toBe(1);
    release(5);
    expect(await Promise.all([first, second, other])).toEqual([5, 5, 9]);
    const later = share('pack', async () => 6);
    expect(await later).toBe(6);
  });
  it('hands a failure to every sharer and does not keep it', async () => {
    const share = shareInFlight<number>();
    const failing = () => Promise.reject(new Error('down'));
    const results = await Promise.allSettled([share('pack', failing), share('pack', failing)]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(await share('pack', async () => 1)).toBe(1);
  });
});
