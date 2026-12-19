import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import type { RunnerLook } from '../../../../contract/index.ts';
import { fixture } from '../../../support/daemon/last-snapshot-stop-fixture.ts';

const BUDGET_MS = 1_000;

/** F-0326, the SPEED half: a hanging look never holds a stop for a second. What the stop leaves behind is unit's. */
describe('F-0326 every stop keeps the last screen, masked, before the pane goes', () => {
  test('F-0326 a look that hangs never holds the stop: it completes after the bound in under 1 s', async () => {
    const durations: number[] = [];
    for (let call = 0; call < P99_CALLS; call += 1) {
      // A stop consumes its ferret, so every call gets a fresh one, built outside the clock.
      const f = fixture();
      await f.live('never read');
      f.runner.look = async () => await new Promise<RunnerLook | undefined>(() => {});
      const started = performance.now();
      await f.service.stop(f.id, 'now');
      durations.push(performance.now() - started);
    }
    console.info(describeCalls(durations, BUDGET_MS));
    expect(callProblems(durations, BUDGET_MS)).toEqual([]);
  });
});
