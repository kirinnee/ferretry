import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { sweepWhileUp } from '../../../tail/lib/sweep.ts';

describe('the sweep that runs only while the Tail host is up', () => {
  test('is armed by up, cancelled by any other state and by stop, and never armed twice', async () => {
    const time = fixedClock();
    let runs = 0;
    const sweep = sweepWhileUp({ clock: time, everyMs: 5_000, job: () => (runs += 1) });
    await time.advance(60_000);
    expect(runs).toBe(0); // nothing is armed before the host is up
    sweep.onState('starting');
    await time.advance(60_000);
    expect(runs).toBe(0);
    sweep.onState('up');
    sweep.onState('up');
    await time.advance(15_000);
    expect(runs).toBe(3); // one timer, not two
    sweep.onState('restarting');
    await time.advance(60_000);
    expect(runs).toBe(3);
    sweep.onState('up');
    await time.advance(5_000);
    expect(runs).toBe(4);
    sweep.stop();
    await time.advance(60_000);
    expect(runs).toBe(4);
  });
});
