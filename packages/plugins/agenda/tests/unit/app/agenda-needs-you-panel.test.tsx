/**
 * THE NEEDS-YOU PANEL (S4): the ferrets that wait on the owner, across every machine this device may read, each a way in to
 * the oldest ask of that ferret. It reads each unlocked machine's own `in: 'me'` list through that machine's own runtime.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deviceViewHarness, ensureDom, fakeReachRow, interact, type Mounted, mount } from '@ferretry/app/testing';
import { OpenOverProvider, RouterProvider } from '@ferretry/app/testing/router';
import type { ComponentProps } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { agendaNeedsYouPanel } from '../../../app/views/agenda-needs-you-panel.tsx';
import { fleetIn } from '../../../app/lib/agenda-fleet.ts';
import { askWorld, machineRow, page, row, sortedPages } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, goTo, here, listRequests, spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const A = `fy_daemon_${'a'.repeat(43)}`;
const B = `fy_daemon_${'b'.repeat(43)}`;
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const asClient = (table: ReturnType<typeof tableOf>) => table.runtime.client as unknown as PluginClient;

/** The panel over these machines, drawn as the shell draws a device panel. */
const draw = async (
  machines: readonly { table: ReturnType<typeof tableOf>; machine?: string; locked?: boolean }[],
  holder: object = {},
  over?: ComponentProps<typeof OpenOverProvider>['value'],
): Promise<HTMLElement> => {
  const harness = deviceViewHarness({ plugin: 'agenda', fragments: [] });
  harness.setRows(
    machines.map(each =>
      fakeReachRow({
        daemon: each.table.runtime.connection.daemonId,
        client: asClient(each.table),
        ...(each.machine === undefined ? {} : { machine: each.machine }),
        locked: each.locked ?? false,
      }),
    ),
  );
  const Panel = agendaNeedsYouPanel(holder);
  mounted = await mount(
    <harness.Harness>
      <RouterProvider screens={AGENDA_SCREENS}>
        <OpenOverProvider value={over}>
          <Panel />
        </OpenOverProvider>
      </RouterProvider>
    </harness.Harness>,
  );
  await spin();
  return mounted.container;
};

const ferrets = (root: ParentNode): string[] =>
  [...root.querySelectorAll('[data-sbar-needs-you]')].map(each => each.getAttribute('data-sbar-needs-you') ?? '');

const WAITING = [
  row(1, { title: 'Pick a colour', from: 'ferret-1', at: '2026-12-09T10:05:00.000Z' }),
  row(2, { title: 'Pick a size', from: 'ferret-1', at: '2026-12-09T10:01:00.000Z' }),
  row(3, { title: 'Approve it', from: 'ferret-2', type: 'permission', at: '2026-12-09T10:30:00.000Z' }),
  row(4, { title: 'Build runs', from: 'ferret-3', waiting: 'ferret', at: '2026-12-09T10:40:00.000Z' }),
  row(5, { title: 'Done for today', from: 'ferret-4', type: 'notice', at: '2026-12-09T10:50:00.000Z' }),
];

describe('the Needs-you panel', () => {
  it('lists a way in per ferret that waits on the owner, newest first, naming what the oldest ask asked', async () => {
    const table = tableOf(askWorld({ '': page(WAITING) }), A);
    table.ferrets = [{ id: 'ferret-1', name: 'ms-98' }];
    const root = await draw([{ table }]);
    // A ferret's turn and a notice are not the owner's: only ferret-1 and ferret-2 are listed, newest raise first.
    expect(ferrets(root)).toEqual(['ferret-2', 'ferret-1']);
    const links = [...root.querySelectorAll('[data-sbar-needs-you]')];
    expect(links[1]?.querySelector('.fy-sbar__name')?.textContent).toBe('Ms-98');
    expect(links[1]?.querySelector('.fy-sbar__ask')?.textContent).toBe('! Pick a size');
    expect(links[1]?.querySelector('[data-unread-badge]')?.getAttribute('data-count')).toBe('2');
    // A ferret the list has not named is the callsign its id spells; one machine's heading says the machine.
    expect(links[0]?.querySelector('.fy-sbar__name')?.textContent).toBe('Ferret-2');
    expect(root.querySelector('.fy-sbar__machine')).toBeNull();
    // The lists asked are the machine's own, "in: me", the items and the Requests, and each is read once.
    expect(table.world.daemon.asked.find(each => each.route === 'GET /v1/agenda/asks')?.query?.in).toBe('me');
    expect(listRequests(table)).toBe(2);
  });

  it('lists a ferret that stands at a command to allow, though the machine keeps that in the list of Requests', async () => {
    const world = askWorld();
    world.daemon.pagesFor = sortedPages(() => [
      machineRow(1, 'conversation', 'conversation.prompt:p:permission:ferret-1:x', {
        type: 'permission',
        title: 'Run the watering script',
        from: 'ferret-1',
      }),
    ]);
    const root = await draw([{ table: tableOf(world, A) }]);
    expect(ferrets(root)).toEqual(['ferret-1']);
    expect(root.querySelector('.fy-sbar__ask')?.textContent).toBe('! Run the watering script');
  });

  it('a tap goes to the oldest ask of that ferret, on that machine', async () => {
    const table = tableOf(askWorld({ '': page(WAITING) }), A);
    const root = await draw([{ table }]);
    await interact(() => (root.querySelector('[data-sbar-needs-you="ferret-1"]') as HTMLElement).click());
    expect(here()).toBe(`/d/${A}/agenda/ferret-1/A2`);
  });

  it('marks the ferret whose ask page is open', async () => {
    const table = tableOf(askWorld({ '': page(WAITING) }), A);
    goTo(`/d/${A}/agenda/ferret-1/A2`);
    const root = await draw([{ table }]);
    const current = [...root.querySelectorAll('[data-sbar-needs-you]')].filter(
      link => link.getAttribute('aria-current') === 'page',
    );
    expect(current.map(link => link.getAttribute('data-sbar-needs-you'))).toEqual(['ferret-1']);
    // The same ferret id on another machine, or another screen, is not it.
    await mounted?.unmount();
    goTo(`/d/${B}/agenda/ferret-1/A2`);
    const other = await draw([{ table }]);
    expect(other.querySelector('[aria-current="page"]')).toBeNull();
  });

  it('marks the ferret whose item is open OVER another page', async () => {
    const table = tableOf(askWorld({ '': page(WAITING) }), A);
    goTo(`/d/${A}`);
    const screen = AGENDA_SCREENS.find(each => each.id === 'agenda-ask');
    const root = await draw([{ table }], {}, {
      route: { kind: 'screen', daemon: A, screen, params: { ferret: 'ferret-1', ask: 'A2' } },
      entryKey: 'over',
    } as never);
    expect(root.querySelector('[aria-current="page"]')?.getAttribute('data-sbar-needs-you')).toBe('ferret-1');
  });

  it('names each machine on its rows when there is more than one, and reads each through its own runtime', async () => {
    const one = tableOf(askWorld({ '': page([row(1, { from: 'ferret-1' })]) }), A);
    const two = tableOf(askWorld({ '': page([row(2, { from: 'ferret-9', at: '2026-12-09T11:00:00.000Z' })]) }), B);
    const holder = {};
    const root = await draw(
      [
        { table: one, machine: 'Desktop' },
        { table: two, machine: 'Laptop' },
      ],
      holder,
    );
    expect(
      [...root.querySelectorAll('[data-sbar-needs-you]')].map(l => [
        l.getAttribute('data-sbar-needs-you'),
        l.querySelector('.fy-sbar__machine')?.textContent,
      ]),
    ).toEqual([
      ['ferret-9', 'Laptop'],
      ['ferret-1', 'Desktop'],
    ]);
    // One fleet per holder: both machines' runtimes are the ones the rest of the half reads.
    expect(fleetIn(holder).clientOf(A as never)).toBe(one.runtime.client);
    expect(fleetIn(holder).clientOf(B as never)).toBe(two.runtime.client);
    expect(listRequests(one)).toBe(2);
    expect(listRequests(two)).toBe(2);
  });

  it('reads no locked machine', async () => {
    const open = tableOf(askWorld({ '': page([row(1, { from: 'ferret-1' })]) }), A);
    const locked = tableOf(askWorld({ '': page([row(2, { from: 'ferret-2' })]) }), B);
    const root = await draw([{ table: open }, { table: locked, locked: true }]);
    expect(ferrets(root)).toEqual(['ferret-1']);
    expect(listRequests(locked)).toBe(0);
    // And with one machine open, the rows do not name the machine.
    expect(root.querySelector('.fy-sbar__machine')).toBeNull();
  });

  it('never draws what this device only remembers as a need', async () => {
    const w = askWorld({ '': page(WAITING) });
    await draw([{ table: tableOf(w, A) }]);
    await mounted?.unmount();
    w.daemon.hang = true;
    const root = await draw([{ table: tableOf(w, A) }]);
    expect(root.innerHTML).toBe('');
  });

  it('says that more waits when a machine holds more than was read, and leads into its Agenda', async () => {
    const more = (root: ParentNode) => root.querySelector<HTMLElement>('[data-sbar-needs-more]');
    const whole = await draw([{ table: tableOf(askWorld({ '': page(WAITING) }), A) }]);
    expect(more(whole)).toBeNull();
    await mounted?.unmount();
    const root = await draw([
      { table: tableOf(askWorld({ '': page(WAITING, 'p2') }), A), machine: 'Desktop' },
      { table: tableOf(askWorld({ '': page([]) }), B), machine: 'Laptop' },
    ]);
    expect(root.querySelector('.fy-sbar__count')?.textContent).toBe('2+');
    expect(more(root)?.textContent).toBe('More in the AgendaDesktop');
    await interact(() => more(root)?.click());
    expect(here()).toBe(`/d/${A}/agenda`);
    await mounted?.unmount();
    // Nobody among the newest, but more behind them: the way in stands, and no number is made up.
    const behind = await draw([{ table: tableOf(askWorld({ '': page([WAITING[4] as never], 'p2') }), A) }]);
    expect(ferrets(behind)).toEqual([]);
    expect(behind.querySelector('.fy-sbar__count')).toBeNull();
    expect(more(behind)?.textContent).toBe('More in the Agenda');
  });

  it('draws nothing when nobody waits', async () => {
    const root = await draw([{ table: tableOf(askWorld({ '': page([WAITING[3] as never]) }), A) }]);
    expect(root.innerHTML).toBe('');
  });
});
