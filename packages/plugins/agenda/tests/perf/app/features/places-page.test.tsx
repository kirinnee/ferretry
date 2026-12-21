/**
 * THE AGENDA PAGE'S COLD PAINT BUDGET (G1a, PLAN §9): with a page already held on this device and a machine that never
 * answers, the held rows are in the DOM within 300 ms of mounting. The correctness half (the same rows drawn, exactly one
 * request of any route, read-only) is `tests/unit/app/features/places-page.test.tsx`.
 *
 * This is the test RIG's number (happy-dom, one process): the real-device number needs the device — see the PR's GAP.
 *
 * A cold paint needs its own held page each time, so it is mounted 101 times, each from a fresh
 * world whose page is held first (outside the clock), and the p99 of those mounts is held to the budget.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { callProblems, describeCalls, P99_CALLS } from '@ferretry/std/testing/gaps';
import { PlacesPage } from '../../../../app/features/places/places-page.tsx';
import { askWorld, page, row } from '../../../support/app/ask-world.ts';
import { mountShell, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** The cold-paint budget of PLAN §9, in milliseconds. */
const COLD_PAINT_MS = 300;

describe('the Agenda page’s cold paint', () => {
  it('draws the held rows within 300 ms of mounting, the machine never answering', async () => {
    const durations: number[] = [];
    for (let call = 0; call < P99_CALLS; call += 1) {
      const world = askWorld({ '': page([row(1, { title: 'Pick a colour' }), row(2), row(3)]) });
      mounted = await mountShell(
        <PlacesPage
          onOpen={() => {}}
          onOpenCard={() => {}}
          onPlace={() => {}}
          place="inbox"
          runtime={tableOf(world).runtime}
        />,
      );
      await mounted.unmount();
      world.daemon.hang = true;
      const cold = tableOf(world);
      const started = performance.now();
      mounted = await mountShell(
        <PlacesPage onOpen={() => {}} onOpenCard={() => {}} onPlace={() => {}} place="inbox" runtime={cold.runtime} />,
      );
      durations.push(performance.now() - started);
      expect(mounted.container.querySelector('[data-place-body="inbox"] .fy-ask-row__title')?.textContent).toBe(
        'Pick a colour',
      );
      await mounted.unmount();
      mounted = null;
    }
    console.info(describeCalls(durations, COLD_PAINT_MS));
    expect(callProblems(durations, COLD_PAINT_MS)).toEqual([]);
  });
});
