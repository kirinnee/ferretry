import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  bootOnALoop,
  type HomeOnALoop,
  loopRows,
  LOOPS_UNSAID,
  ran,
  rowsOf,
  writePlugins,
} from './support/loop-home.ts';

/**
 * LOOPS STARTS OFF, AND A LOOP THAT WAS RUNNING LOSES NOTHING, on a real daemon with the real `fy`: a home that says no word of Loops (`work: on`
 * alone, as a home from before the switch does) has it off after a restart; fy and the task say so, and every row Loops keeps stays as it is.
 * The way back is the file beside this one (`loops-on-again-keeps-a-running-loop-real-daemon.test.ts`): one `fy daemon restart` costs 14 s, and a
 * test file may take 30 s, so the restart that puts the home as an update leaves it is the set-up here.
 */

setDefaultTimeout(180_000);

let home: HomeOnALoop;
beforeAll(async () => {
  home = await bootOnALoop();
  // The update: the same home, on a daemon that has Loops off where nobody said yes.
  await writePlugins(home.daemon, LOOPS_UNSAID);
  await ran(home.daemon, 'owner', 'daemon', 'restart');
});
afterAll(async () => await home?.daemon.dispose());

describe('Loops starts off', () => {
  it('after an update a home that never said yes has it off, and none of its rows changes', async () => {
    const { daemon, id, running } = home;
    const before = loopRows(daemon);
    // The switch-off itself loses none of them (the loop may have written one more until it stopped).
    expect(running.some(([, count]) => count > 0)).toBe(true);
    const kept = new Map(rowsOf(before, id));
    for (const [table, count] of running) expect(kept.get(table) ?? 0, table).toBeGreaterThanOrEqual(count);
    const off = await daemon.fy('owner', ['round', 'status', id]);
    expect(off.code).not.toBe(0);
    expect(`${off.err}${off.out}`).toContain('Loops is turned off');
    // Nobody waits in silence for a loop that is off: the task says so.
    let task = '';
    for (const until = Date.now() + 30_000; Date.now() < until && !task.includes('stands still'); await Bun.sleep(500))
      task = (await ran(daemon, 'owner', 'task', 'show', id, '--json')).out;
    expect(task).toContain('Loops is off: the loop of this task stands still');
    expect(loopRows(daemon)).toEqual(before);
  });
});
