import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  bootOnALoop,
  type HomeOnALoop,
  loopRows,
  LOOPS_ON,
  LOOPS_UNSAID,
  rowsOf,
  runState,
  writePlugins,
} from './support/loop-home.ts';

/**
 * A LOOP THAT WAS RUNNING IS ACTIVE AGAIN WHEN LOOPS IS SWITCHED ON, on a real daemon with the real `fy`: the home had its loop running, was
 * started without the word of Loops (so it stood still), and the owner then said yes. The way there is the file beside this one
 * (`loops-off-keeps-a-running-loop-real-daemon.test.ts`). The set-up leaves the daemon stopped with the yes written, so the one start the test
 * counts IS the switch to on: a start costs 8 s, and a test file may take 30 s.
 */

setDefaultTimeout(180_000);

let home: HomeOnALoop;
beforeAll(async () => {
  home = await bootOnALoop();
  const { daemon } = home;
  // The update: the same home, started with Loops off where nobody said yes.
  await writePlugins(daemon, LOOPS_UNSAID);
  await daemon.halt();
  await daemon.resume();
  const off = await daemon.fy('owner', ['round', 'status', home.id]);
  expect(`${off.err}${off.out}`).toContain('Loops is turned off');
  // The owner says yes while it runs off (in effect at once; the plugins it names start with the daemon), and the daemon is stopped.
  await writePlugins(daemon, LOOPS_ON);
  await daemon.halt();
});
afterAll(async () => await home?.daemon.dispose());

describe('Loops is switched on again', () => {
  it('should have the same run active, with the rows it had', async () => {
    const { daemon, id, running } = home;

    await daemon.resume();

    expect(await runState(daemon, id)).toBe('active');
    const kept = new Map(rowsOf(loopRows(daemon), id));
    for (const [table, count] of running) expect(kept.get(table) ?? 0, table).toBeGreaterThanOrEqual(count);
  });
});
