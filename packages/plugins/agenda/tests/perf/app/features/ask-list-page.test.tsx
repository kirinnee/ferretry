/**
 * THE AGENDA PAGE'S COLD PAINT BUDGET (G1a, PLAN §9): with a page already held on this device and a machine that never
 * answers, the held rows are in the DOM within 300 ms of mounting. The correctness half (the same rows drawn, exactly one
 * request of any route, read-only) is `tests/unit/app/features/ask-list-page.test.tsx`.
 *
 * This is the test RIG's number (happy-dom, one process): the real-device number needs the device — see the PR's GAP.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskListPage } from '../../../../app/features/agenda/ask-list-page.tsx';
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
    const world = askWorld({ '': page([row(1, { title: 'Pick a colour' }), row(2), row(3)]) });
    mounted = await mountShell(<AskListPage onOpen={() => {}} runtime={tableOf(world).runtime} />);
    await mounted.unmount();
    world.daemon.hang = true;
    const cold = tableOf(world);
    const started = performance.now();
    mounted = await mountShell(<AskListPage onOpen={() => {}} runtime={cold.runtime} />);
    const elapsed = performance.now() - started;
    expect(mounted.container.querySelector('[data-asks-group="needs-you"] .fy-ask-row__title')?.textContent).toBe(
      'Pick a colour',
    );
    expect(elapsed).toBeLessThan(COLD_PAINT_MS);
  });
});
