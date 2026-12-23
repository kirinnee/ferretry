import { beforeEach, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { packHow, timeHow } from '../../../app/features/time/time-preferences.ts';
import { TimePanel } from '../../../app/features/time/time-panel.tsx';
import { DaemonCallError } from '../../../app/shell.ts';
import { fakeClient } from './support/client.ts';
import { openSection, startClosed } from './support/folds.ts';
import { pageClock } from './support/page-clock.ts';
import { FERRET, timeAnalysis } from './support/time-analysis.ts';
import { timePack } from './support/time-pack.ts';
import { TREE } from './support/time-calls.ts';
import { timePackCalls } from './support/time-pack-calls.ts';

startClosed();
beforeEach(() => {
  timeHow.write('order');
  packHow.write('lanes');
});
const clock = pageClock();
const pause = (ms: number) => clock.wait(ms);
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

  it('finds a program that has time alone and no stack of its own: by program, a typed "jq" has its row', async () => {
    const tree = {
      ...TREE,
      groups: TREE.groups.map((group, at) =>
        at === 0 ? { ...group, alone: [...group.alone, { word: 'jq' as const, ms: 2_400_000 }] } : group,
      ),
    };
    const { view } = await packPage(() => timePackCalls({ tree }));
    await openSection(view.container, 'pack-command-tree');
    await pause(20);
    const section = sectionOf(view.container);
    const radio = (name: string) =>
      [...section.querySelectorAll('[role="radio"]')].find(each => each.textContent === name) as HTMLElement;
    await interact(() => radio('By program').click());
    await interact(() => (section.querySelector('[data-tree-filter-toggle]') as HTMLElement).click());
    await interact(() => {
      const input = section.querySelector('[data-tree-filter] input') as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'jq');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(section.querySelector('[data-tree-none]')).toBeNull();
    expect(section.querySelector('[data-tree-row="word:jq"]')).not.toBeNull();
    // by kind there is no stack to show for it, and the page says so
    await interact(() => radio('By kind of work').click());
    expect(section.querySelector('[data-tree-none]')?.textContent).toContain('Nothing matches this filter.');
    await view.unmount();
  });

  it('says an empty pack in its own words: no readings for any, and ferrets not read yet', async () => {
    const empty = { groups: [], unmeasured: 6, leftOut: 0, noEnd: 0 };
    const none = await packPage(() =>
      timePackCalls({
        tree: empty,
        ferrets: { total: 6, shown: 6, read: 6, partial: 0, unread: 0, unreadable: 0, noReadings: 6 },
        meter: { state: 'off', why: 'No readings right now: the call meter has no numbers for these ferrets yet.' },
      }),
    );
    await openSection(none.view.container, 'pack-command-tree');
    await pause(20);
    let section = sectionOf(none.view.container);
    // one sentence, and no line over it that says the same
    expect(section.querySelector('[data-pack-tree-missing]')).toBeNull();
    expect(section.querySelector('[data-tree-say]')?.textContent).toBe(
      'Nothing was measured for these ferrets. Commands are measured while they run, so older ones have no numbers.',
    );
    expect(section.textContent).not.toContain('this ferret');
    await none.view.unmount();
    const unread = await packPage(() =>
      timePackCalls({
        tree: { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 },
        ferrets: { total: 6, shown: 6, read: 0, partial: 0, unread: 6, unreadable: 0, noReadings: 0 },
      }),
    );
    await openSection(unread.view.container, 'pack-command-tree');
    await pause(20);
    section = sectionOf(unread.view.container);
    expect(section.querySelector('[data-pack-tree-missing]')).toBeNull();
    expect(section.querySelector('[data-tree-say]')?.textContent).toBe('Not read far enough yet to show any command.');
    expect(section.textContent).not.toContain('this ferret');
    await unread.view.unmount();
    // old ones read first have no numbers (the daemon says "off") and newer ones are not read yet: the page does not say "nothing was measured"
    const early = await packPage(() =>
      timePackCalls({
        tree: { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 },
        ferrets: { total: 12, shown: 12, read: 4, partial: 0, unread: 8, unreadable: 0, noReadings: 4 },
        meter: { state: 'off', why: 'No readings right now: the call meter has no numbers for this ferret yet.' },
      }),
    );
    await openSection(early.view.container, 'pack-command-tree');
    await pause(20);
    section = sectionOf(early.view.container);
    expect(section.querySelector('[data-tree-say]')?.textContent).toBe('Not read far enough yet to show any command.');
    expect(section.querySelector('[data-pack-tree-missing]')?.textContent).toBe('4 ferrets have no readings.');
    expect(section.textContent).not.toContain('Nothing was measured');
    await early.view.unmount();
  });

  it('reads the pack tree again every 30 s, running ferrets or not, and not every 5 s', async () => {
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== undefined && ms >= 1_000) delays.push(ms);
      return real(run, ms, ...rest);
    }) as typeof setTimeout;
    try {
      const { view } = await packPage(() => timePackCalls({ live: true }));
      await openSection(view.container, 'pack-command-tree');
      await pause(60);
      expect(delays).toContain(30_000);
      expect(delays).not.toContain(5_000);
      await view.unmount();
    } finally {
      globalThis.setTimeout = real;
    }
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
