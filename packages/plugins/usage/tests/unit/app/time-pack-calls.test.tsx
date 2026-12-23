import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { DaemonCallError } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';
import { openSection, startClosed } from './support/folds.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { timePack } from './support/time-pack.ts';
import { timePackCalls } from './support/time-pack-calls.ts';

startClosed();
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});
const pause = (ms: number) => interact(() => new Promise(resolve => setTimeout(resolve, ms)));
const sectionOf = (container: HTMLElement) => container.querySelector('[data-fold="pack-command-tree"]') as HTMLElement;

/** The pack page of a ferret with helpers, its command tree section still closed. */
async function packPage(answer: () => unknown, pollMs?: number) {
  const client = fakeClient({
    'GET /v1/ferrets/:ferretId/time': () => ({ ...timeAnalysis(), helpers: 5 }),
    'GET /v1/ferrets/:ferretId/time/pack': () => timePack(),
    'GET /v1/ferrets/:ferretId/time/pack/calls': answer,
  });
  const view = await mount(
    <TimePanel client={client} subject={FERRET} {...(pollMs === undefined ? {} : { pollMs })} />,
  );
  await pause(20);
  const pack = [...view.container.querySelectorAll('[role="radio"], button')].find(each => each.textContent === 'Pack');
  await interact(() => (pack as HTMLElement).click());
  await pause(20);
  const reads = () => client.calls.filter(call => call.route.endsWith('/time/pack/calls'));
  return { client, view, reads };
}

describe('usage#0 Time: the command tree over the pack', () => {
  it('keeps the last good tree when a later read fails, and says since when', async () => {
    let asks = 0;
    const { view } = await packPage(() => {
      asks += 1;
      if (asks > 1) throw new DaemonCallError(500, 'broken', 'the daemon could not add the commands up');
      return timePackCalls();
    }, 30);
    await openSection(view.container, 'pack-command-tree');
    await pause(200);
    expect(asks).toBeGreaterThan(1);
    const section = sectionOf(view.container);
    expect(section.textContent).toContain('Type checks');
    expect(section.querySelector('[data-time-stale]')?.textContent).toMatch(/^Not updated since \d{1,2}:\d{2} [AP]M$/);
    expect(section.querySelector('[role="alert"]')).toBeNull();
    await view.unmount();
  });

  it('starts closed and reads nothing; open, it reads once and draws the same tree as one ferret’s', async () => {
    const { view, reads } = await packPage(() => timePackCalls());
    const section = sectionOf(view.container);
    expect(section.textContent?.replaceAll('\u00a0', ' ')).toContain('What ran inside the commands of 6 ferrets');
    expect(reads()).toHaveLength(0);
    expect(section.querySelector('[data-pack-tree]')).toBeNull(); // a closed section mounts nothing
    await openSection(view.container, 'pack-command-tree');
    await pause(20);
    expect(reads()).toHaveLength(1);
    const body = sectionOf(view.container);
    expect(body.querySelector('[data-pack-tree]')).not.toBeNull();
    expect(body.querySelector('[data-pack-tree-missing]')).toBeNull(); // everything was read: no line over it
    expect(body.textContent).toContain('Type checks');
    expect(body.querySelector('[data-tree-table]')).not.toBeNull();
    await view.unmount();
  });

  it('says what is missing in one line: what the limits left out, what could not be read and what has no readings', async () => {
    const { view } = await packPage(() =>
      timePackCalls({
        ferrets: { total: 8, shown: 6, read: 3, partial: 1, unread: 1, unreadable: 1, noReadings: 2 },
      }),
    );
    await openSection(view.container, 'pack-command-tree');
    await pause(20);
    expect(sectionOf(view.container).querySelector('[data-pack-tree-missing]')?.textContent).toBe(
      'Showing 6 of 8 ferrets. Read so far: 3 of 6 ferrets. 1 ferret could not be read. 2 ferrets have no readings.',
    );
    await view.unmount();
  });

  it('says why when the meter is off, in its own words, and refuses with "Try again" that asks once more', async () => {
    let asks = 0;
    const { view, reads } = await packPage(() => {
      asks += 1;
      if (asks === 1) throw new DaemonCallError(500, 'broken', 'The daemon could not add the commands up.');
      return timePackCalls({
        tree: { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 },
        meter: { state: 'off', why: 'This daemon has no call meter (it measures on Linux only).' },
      });
    });
    await openSection(view.container, 'pack-command-tree');
    await pause(20);
    const section = sectionOf(view.container);
    expect(section.textContent).toContain('The daemon could not add the commands up.');
    const retry = [...section.querySelectorAll('button')].find(each => each.textContent === 'Try again');
    await interact(() => (retry as HTMLElement).click());
    await pause(20);
    expect(reads()).toHaveLength(2);
    expect(sectionOf(view.container).textContent).toContain('This daemon has no call meter');
    await view.unmount();
  });
});
