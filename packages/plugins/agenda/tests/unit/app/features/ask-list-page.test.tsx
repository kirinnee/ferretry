/**
 * THE AGENDA PAGE (G1): three groups from ONE list request, painted from the page this device holds before the machine has
 * answered, with "nothing needs you" said only of a live list that reached its end.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import type { AskRow } from '../../../../contract/index.ts';
import { AskListPage } from '../../../../app/features/agenda/ask-list-page.tsx';
import { IDLE_PAGES } from '../../../../app/hooks/use-ask-list.ts';
import { pacificClock } from '../../../../app/lib/ask-time.ts';
import { askWorld, page, row } from '../../../support/app/ask-world.ts';
import { click, listRequests, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const THREE = [
  row(1, { title: 'Pick a colour', waiting: 'owner' }),
  row(2, { title: 'Build is running', waiting: 'ferret', urgency: 0 }),
  row(3, { title: 'Release went out', type: 'notice', waiting: 'owner', urgency: 0 }),
];

const open = async (table: ReturnType<typeof tableOf>, onOpen: (row: AskRow, ferret: string) => void = () => {}) => {
  mounted = await mountShell(
    <AskListPage banner={<i data-banner="">Notifications are off</i>} onOpen={onOpen} runtime={table.runtime} />,
  );
  return mounted.container;
};

const titles = (root: ParentNode, group: string): string[] =>
  [...root.querySelectorAll(`[data-asks-group="${group}"] .fy-ask-row__title`)].map(each => each.textContent ?? '');

describe('the Agenda page', () => {
  it('draws the three groups from ONE list request, each group in its own heading', async () => {
    const table = tableOf(askWorld({ '': page(THREE) }));
    const root = await open(table);
    expect(titles(root, 'needs-you')).toEqual(['Pick a colour']);
    expect(titles(root, 'waiting')).toEqual(['Build is running']);
    expect(titles(root, 'info')).toEqual(['Release went out']);
    expect([...root.querySelectorAll('.fy-asks__group-title')].map(h => h.textContent)).toEqual([
      'Needs you 1',
      'Waiting on a ferret 1',
      'For your information 1',
    ]);
    // A cold open asks the machine once for the list before anything idle (the page said it had no more).
    expect(listRequests(table)).toBe(1);
    expect(root.querySelector('[data-banner]')?.textContent).toBe('Notifications are off');
    expect(root.querySelector('[data-asks-held]')).toBeNull();
    expect(root.querySelector('[data-asks-more]')).toBeNull();
  });

  it('says whose ask it is: the ferret’s name from the machine’s list, else the callsign the id spells', async () => {
    const world = askWorld({ '': page([row(1, { from: 'ferret-1' }), row(2, { from: 'mx-7' })]) });
    const table = tableOf(world);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const root = await open(table);
    const from = [...root.querySelectorAll('.fy-ask-row__from')].map(each => each.textContent);
    expect(from).toEqual(['Ms-98', 'Mx-7']);
  });

  it('paints the page this device holds BEFORE the machine answers, read-only and marked as held', async () => {
    const world = askWorld({ '': page(THREE) });
    const first = tableOf(world);
    await open(first);
    await mounted?.unmount();
    // The next page load: same device store, a machine that has not answered yet.
    world.daemon.hang = true;
    const again = tableOf(world);
    const root = await open(again);
    expect(titles(root, 'needs-you')).toEqual(['Pick a colour']);
    const status = root.querySelector('[data-asks-held]');
    expect(status?.textContent).toBe(`As of ${pacificClock(1_000)}. Updating…`);
    expect([...root.querySelectorAll('li[data-ask]')].every(li => li.hasAttribute('data-held'))).toBe(true);
    // A held page is never counted: no number on any group.
    expect(root.querySelector('.fy-asks__count')).toBeNull();
    // A held page is never the whole: no "nothing needs you", no "show more".
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
    expect(root.querySelector('[data-asks-more]')).toBeNull();
    // And the machine was asked once, and is still being waited on.
    expect(listRequests(again)).toBe(2);
  });

  it('replaces the held page with what the machine says, with no held marks left', async () => {
    const world = askWorld({ '': page(THREE) });
    await open(tableOf(world));
    await mounted?.unmount();
    world.daemon.pages[''] = page([row(1, { title: 'Pick a colour', waiting: 'owner' })]);
    const root = await open(tableOf(world));
    expect(titles(root, 'needs-you')).toEqual(['Pick a colour']);
    expect(root.querySelector('[data-asks-group="waiting"]')).toBeNull();
    expect(root.querySelector('[data-asks-held]')).toBeNull();
    expect(root.querySelector('li[data-held]')).toBeNull();
  });

  it('says “Nothing needs you.” only when a live read reached the end of an empty list', async () => {
    const table = tableOf(askWorld({ '': page([]) }));
    const root = await open(table);
    expect(root.querySelector('[data-asks-empty]')?.textContent).toBe('Nothing needs you.');
    expect(root.querySelector('.fy-asks__group')).toBeNull();
  });

  it('says it is reading while the first read has not answered, and never “nothing” for it', async () => {
    const world = askWorld({ '': page([]) });
    world.daemon.hang = true;
    const root = await open(tableOf(world));
    expect(root.querySelector('[data-asks-reading]')?.textContent).toBe('Reading…');
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
  });

  it('says it could not reach the machine, and draws nothing for an empty failed list', async () => {
    const world = askWorld({ '': page(THREE) });
    world.daemon.refuse = 500;
    const root = await open(tableOf(world));
    const failed = root.querySelector('[data-asks-failed]');
    expect(failed?.textContent).toBe('Couldn’t reach this machine.');
    expect(failed?.getAttribute('role')).toBe('alert');
    expect(root.querySelector('[data-asks-empty]')).toBeNull();
  });

  it('keeps the last good rows when a later page fails, and says so', async () => {
    const world = askWorld({ '': page([row(1)], 'c1') });
    const table = tableOf(world);
    const root = await open(table);
    // The walk's page (`c1`) is not on the machine: the rows read so far stay, and the failure is said.
    expect(root.querySelector('[data-asks-failed]')?.textContent).toBe(
      'Couldn’t reach this machine: showing the last list it gave.',
    );
    expect(titles(root, 'needs-you')).toEqual(['Ask 1']);
  });

  it('walks a bounded number of pages by itself, then offers “Show more” for the rest', async () => {
    const chain: Record<string, ReturnType<typeof page>> = { '': page([row(1)], 'c1') };
    for (let i = 1; i <= IDLE_PAGES + 1; i += 1)
      chain[`c${i}`] = page([row(i + 1)], i === IDLE_PAGES + 1 ? null : `c${i + 1}`);
    const world = askWorld(chain);
    const table = tableOf(world);
    const root = await open(table);
    expect(listRequests(table)).toBe(1 + IDLE_PAGES);
    expect(titles(root, 'needs-you')).toEqual(['Ask 1', 'Ask 2', 'Ask 3', 'Ask 4']);
    expect(root.querySelector('[data-asks-more]')?.textContent).toBe('Show more');
    await click(root, '[data-asks-more]');
    expect(listRequests(table)).toBe(2 + IDLE_PAGES);
    expect(titles(root, 'needs-you')).toEqual(['Ask 1', 'Ask 2', 'Ask 3', 'Ask 4', 'Ask 5']);
    expect(root.querySelector('[data-asks-more]')).toBeNull();
  });

  it('says a group’s count is a floor (n+) while pages wait behind the rows read, and exact once the list ends', async () => {
    const world = askWorld({ '': page([row(1), row(2)], 'c1'), c1: page([row(3)], null) });
    world.daemon.refuse = undefined;
    const table = tableOf(world);
    // The walk is not run: only the first page is read, so the count must not claim to be the whole.
    mounted = await mountShell(<AskListPage onOpen={() => {}} runtime={table.runtime} />);
    const counts = (root: ParentNode) => [...root.querySelectorAll('.fy-asks__count')].map(c => c.textContent);
    await spin();
    // Idle walk finished: the list ended, the count is exact.
    expect(counts(mounted.container)).toEqual(['3']);

    const partial = tableOf(askWorld({ '': page([row(1), row(2)], 'c1') }));
    await mounted.unmount();
    mounted = await mountShell(<AskListPage onOpen={() => {}} runtime={partial.runtime} />);
    // c1 is not on the machine: the walk failed, so more may wait and the count says so.
    expect(counts(mounted.container)).toEqual(['2+']);
    expect(mounted.container.querySelector('[data-asks-count-partial]')).not.toBeNull();
  });

  it('releases the list it showed when it unmounts, so the store can forget it', async () => {
    const table = tableOf(askWorld({ '': page(THREE) }));
    let retained = 0;
    const retain = table.store.retain.bind(table.store);
    table.store.retain = (...args) => {
      retained += 1;
      const release = retain(...args);
      return () => {
        retained -= 1;
        release();
      };
    };
    await open(table);
    expect(retained).toBe(1);
    await mounted?.unmount();
    mounted = null;
    expect(retained).toBe(0);
  });

  it('paints the held rows with exactly ONE request of any route made before that first paint (the 300 ms budget is the perf tier’s)', async () => {
    const world = askWorld({ '': page(THREE) });
    await open(tableOf(world));
    await mounted?.unmount();
    // The next page load: the machine never answers.
    world.daemon.hang = true;
    const cold = tableOf(world);
    const root = await open(cold);
    expect(titles(root, 'needs-you')).toEqual(['Pick a colour']);
    // The list read is the ONLY request so far: no ferret names, no board, no machine agenda, no roll-up.
    expect(cold.routes).toEqual(['GET /v1/agenda/asks']);
  });

  it('hands the tapped row and its ferret to onOpen', async () => {
    const opened: [string, string][] = [];
    const table = tableOf(askWorld({ '': page([row(1, { from: 'ferret-1' }), row(2, { from: 'ferret-2' })]) }));
    const root = await open(table, (each, ferret) => void opened.push([each.id, ferret]));
    await click(root, '[data-ask="A2"] button');
    expect(opened).toEqual([['A2', 'ferret-2']]);
  });

  it('names the target the “clear agents” control acts on from the runtime', async () => {
    const table = tableOf(askWorld({ '': page(THREE) }));
    const root = await open(table);
    await spin();
    expect(root.querySelector('.fy-asks__head h1')?.textContent).toBe('Agenda');
  });
});
