/**
 * The ferret list component. Ported from today's `sessions-bar.test.tsx` (lists by project and marks the open one,
 * titles, hides stopped until ticked, keeps the open one, narrows by kind with live counts, opens on Mine, still
 * reading / nothing running, navigates from a row), over the scripted daemon. Left out: the badge, preview, switch
 * marks, machine switcher, finder and foot places (not Ferrets'), and the ⋯ options menu's other rows (Show stopped is the menu's toggle here).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { forgetPageLines, pageSays, RouterProvider, WithViewPlace } from '@ferretry/app/testing';
import { deviceControls, type ModeFilter, type ScreenRef } from '@ferretry/app';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import type { FerretSummary } from '../../../../contract/index.ts';
import { interact, type Mounted, mount, must, pressKey } from '../support/dom.ts';
import { type ListDaemon, listDaemon, summary as ferretSummary } from './support.ts';

const SCREENS: readonly ScreenRef[] = [
  { plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' },
  { plugin: 'conversation', id: 'chat', path: 'ferrets/:ferret/chat', label: 'Chat' },
];

const recent = new Date(Date.parse('2026-10-16T12:00:00.000Z') - 60_000).toISOString();
const FERRETS: readonly FerretSummary[] = [
  ferretSummary('hadi-1', {
    name: 'hadi',
    title: 'Fix the stuck sign-in',
    folder: '/work/ferretry',
    mode: 'auto',
    state: 'working',
    stateAt: recent,
  }),
  ferretSummary('maryah-1', {
    name: 'maryah',
    title: 'Meadow work',
    folder: '/work/home-manager',
    mode: 'auto',
    state: 'idle',
    stateAt: recent,
  }),
  ferretSummary('nameless', {
    name: 'nem',
    title: undefined,
    folder: '/work/home-manager',
    mode: 'auto',
    state: 'idle',
    stateAt: recent,
  }),
];

let mounted: Mounted | undefined;
beforeEach(() => {
  // The kind a device remembers is part of the app's controls, which live in the browser's own storage.
  localStorage.clear();
  // The controls are one store per page, so what a test set must be put back for the next.
  deviceControls().setDeviceControls({ showStopped: false, density: null });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
  window.history.pushState(null, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

/** `mode` is what the device remembers: All unless a test says otherwise; `null` is a new device; 'keep' leaves it. */
const draw = async (
  daemon: ListDaemon,
  path = '/d/alpha/ferrets/hadi-1/chat',
  mode: ModeFilter | null | 'keep' = 'all',
): Promise<HTMLElement> => {
  if (mode !== 'keep') deviceControls().setDeviceControls({ sessionsMode: mode });
  window.history.pushState(null, '', path);
  mounted = await mount(
    <RouterProvider screens={SCREENS}>
      <FerretList client={daemon.client} />
    </RouterProvider>,
  );
  await settle();
  return mounted.container;
};

const click = async (element: Element | null, what: string): Promise<void> => {
  await interact(() => (must(element, what) as HTMLElement).click());
  await settle();
};

const options = (root: ParentNode): HTMLElement | null => root.querySelector<HTMLElement>('[data-sbar-options]');
const menu = (): HTMLElement | null => document.body.querySelector<HTMLElement>('[data-context-menu]');
const showStopped = (): HTMLElement | null =>
  document.body.querySelector<HTMLElement>('[data-menu-key="show-stopped"]');

const ids = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-sbar-session]')].map(node => node.getAttribute('data-sbar-session'));

describe('the ferret list as a column', () => {
  it('S-0405 lists ferrets by folder and marks the open one', async () => {
    const root = await draw(listDaemon(FERRETS));
    const folders = [...root.querySelectorAll('.fy-sbar__project')].map(node => node.textContent?.replace(/\d+$/u, ''));
    expect(folders).toEqual(['home-manager', 'ferretry']);
    const open = must(root.querySelector('[data-sbar-session="hadi-1"]'), 'the open ferret');
    expect(open.getAttribute('aria-current')).toBe('page');
    expect(root.querySelector('[data-sbar-session="maryah-1"]')?.getAttribute('aria-current')).toBeNull();
    // The title is the task, and no callsign line is drawn (it stays in the tooltip).
    expect(open.querySelector('.fy-sbar__name')?.textContent).toBe('Fix the stuck sign-in');
    expect(open.querySelector('[data-sbar-ferret]')).toBeNull();
    expect(open.textContent).not.toContain('Hadi');
    // The group heading already says the project: a row in the group's own folder repeats nothing.
    expect(open.querySelector('[data-sbar-dir]')).toBeNull();
    // A ferret with no task of its own is titled by its folder.
    const nameless = must(root.querySelector('[data-sbar-session="nameless"]'), 'the task-less ferret');
    expect(nameless.querySelector('.fy-sbar__name')?.textContent).toBe('home-manager');
    expect(nameless.querySelector('[data-sbar-ferret]')).toBeNull();
    expect(nameless.textContent).not.toContain('Nem');
    expect(nameless.querySelector('[data-sbar-dir]')).toBeNull();
  });

  it('S-0405 titles a row by its task, else its folder, with no callsign line', async () => {
    const taskless = ferretSummary('taskless-1', {
      name: 'pim',
      title: undefined,
      folder: '/work/ferretry',
      mode: 'auto',
    });
    const root = await draw(listDaemon([...FERRETS, taskless]));
    const row = (id: string) => must(root.querySelector(`[data-sbar-session="${id}"]`), id);
    expect(row('maryah-1').querySelector('.fy-sbar__name')?.textContent).toBe('Meadow work');
    expect(row('maryah-1').querySelector('[data-sbar-ferret]')).toBeNull();
    expect(row('taskless-1').querySelector('.fy-sbar__name')?.textContent).toBe('ferretry');
    expect(row('taskless-1').querySelector('[data-sbar-ferret]')).toBeNull();
    expect(row('taskless-1').textContent).not.toContain('Pim');
    expect(row('maryah-1').getAttribute('title')).toContain('Meadow work — Maryah');
  });

  it('S-0405 hides stopped ferrets until "Show stopped" is switched on in the ⋯ menu, and says how many it is hiding', async () => {
    const stopped = ferretSummary('old-1', {
      name: 'ora',
      title: 'Finished work',
      folder: '/work/ferretry',
      state: 'stopped',
      mode: 'auto',
    });
    const root = await draw(listDaemon([...FERRETS, stopped]));
    expect(ids(root)).not.toContain('old-1');
    // The old standalone checkbox is gone: Show stopped lives only in the ⋯ menu.
    expect(root.querySelector('[data-sbar-show-stopped]')).toBeNull();
    expect(root.querySelector('input[type="checkbox"]')).toBeNull();
    expect(root.querySelector('[data-sbar-filter="all"] .fy-sbar__count')?.textContent).toBe('3');

    await click(options(root), 'the ⋯ button');
    expect(showStopped()?.textContent).toContain('Show stopped(1)');
    expect(showStopped()?.getAttribute('aria-checked')).toBe('false');
    await click(showStopped(), 'Show stopped');
    expect(ids(root)).toContain('old-1');
    expect(root.querySelector('[data-sbar-filter="all"] .fy-sbar__count')?.textContent).toBe('4');
    expect(root.querySelector('[data-sbar-session="old-1"]')?.hasAttribute('data-sbar-stopped')).toBe(true);

    await click(options(root), 'the ⋯ button');
    expect(showStopped()?.getAttribute('aria-checked')).toBe('true');
    expect(showStopped()?.textContent).toBe('Show stopped');
    await click(showStopped(), 'Show stopped');
    expect(ids(root)).not.toContain('old-1');
  });

  it('keeps "Show stopped" on this device: it survives the list being drawn again, and starts off', async () => {
    const stopped = ferretSummary('old-1', { name: 'ora', title: 'Finished work', state: 'stopped', mode: 'auto' });
    const root = await draw(listDaemon([...FERRETS, stopped]));
    expect(deviceControls().snapshot().device.showStopped).toBe(false);
    await click(options(root), 'the ⋯ button');
    await click(showStopped(), 'Show stopped');
    expect(deviceControls().snapshot().device.showStopped).toBe(true);
    await mounted?.unmount();
    const again = await draw(listDaemon([...FERRETS, stopped]), '/d/alpha/ferrets/hadi-1/chat', 'keep');
    expect(ids(again)).toContain('old-1');
    await click(options(again), 'the ⋯ button');
    expect(showStopped()?.getAttribute('aria-checked')).toBe('true');
  });

  it('puts Mine · All · Agents and the ⋯ in ONE row, with the ⋯ last', async () => {
    const root = await draw(listDaemon(FERRETS));
    const row = must(root.querySelector('.fy-sbar__filters'), 'the header row');
    expect([...row.children].map(child => child.tagName)).toEqual(['FIELDSET', 'BUTTON']);
    expect(row.lastElementChild?.getAttribute('data-sbar-options')).toBe('');
  });

  it('opens the ⋯ from the keyboard, Esc closes it, and focus returns to the ⋯', async () => {
    const root = await draw(listDaemon(FERRETS));
    const button = must(options(root), 'the ⋯ button');
    button.focus();
    // A native button turns Enter/Space into a click, which is what opens it.
    await click(button, 'the ⋯ button');
    expect(menu()).not.toBeNull();
    // The first row takes focus; a key on the menu toggles it (Enter or Space), as the menu's own contract.
    expect(document.activeElement).toBe(showStopped());
    await interact(() => pressKey(must(menu(), 'the menu'), 'Escape'));
    await settle();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button);

    await click(button, 'the ⋯ button');
    await interact(() => pressKey(must(menu(), 'the menu'), ' '));
    await settle();
    expect(deviceControls().snapshot().device.showStopped).toBe(true);
    expect(menu()).toBeNull();
  });

  it('S-0405 keeps the open ferret listed even when it has stopped', async () => {
    const stopped = ferretSummary('hadi-1', {
      name: 'hadi',
      title: 'Done',
      folder: '/work/ferretry',
      state: 'stopped',
      mode: 'auto',
    });
    const root = await draw(listDaemon([stopped]));
    expect(root.querySelector('[data-sbar-session="hadi-1"]')).not.toBeNull();
    await mounted?.unmount();
    const away = await draw(listDaemon([stopped]), '/d/alpha/ferrets');
    expect(away.querySelector('[data-sbar-session="hadi-1"]')).toBeNull();
    expect(away.querySelector('.fy-sbar__empty')?.textContent).toBe(
      'No live ferrets — 1 stopped. Switch on Show stopped in the ⋯ menu.',
    );
    expect(away.querySelector('.fy-sbar__empty [data-empty-ferret="sleep"]')).not.toBeNull();
  });

  it('S-0405 narrows by kind with live counts, and says plainly when a kind has nothing', async () => {
    const person = ferretSummary('pat-1', {
      name: 'pat',
      title: 'Pairing',
      mode: 'interactive',
      folder: '/work/ferretry',
    });
    const daemon = listDaemon([FERRETS[0] as FerretSummary, person]);
    const root = await draw(daemon, undefined, null);
    const segment = (id: string) => root.querySelector<HTMLButtonElement>(`[data-sbar-filter="${id}"]`);
    const words = () => ['all', 'auto', 'interactive'].map(id => segment(id)?.textContent);
    // A new device opens on Mine.
    expect(segment('interactive')?.getAttribute('aria-pressed')).toBe('true');
    expect(ids(root)).toEqual(['pat-1']);

    await click(segment('all'), 'All');
    expect(ids(root).sort()).toEqual(['hadi-1', 'pat-1']);
    expect(words()).toEqual(['All2', 'Agents1', 'Mine1']);
    await click(segment('auto'), 'Agents');
    expect(ids(root)).toEqual(['hadi-1']);
    // The numbers are what each segment would show, so choosing one leaves the others' alone.
    expect(words()).toEqual(['All2', 'Agents1', 'Mine1']);

    await mounted?.unmount();
    // A device that never chose a kind, holding only agents: Mine is empty, so the list opens on All (see the next suite).
    // A device that CHOSE Mine and has none of its own says so, and offers the way out.
    const lonely = await draw(listDaemon([FERRETS[0] as FerretSummary]), undefined, 'interactive');
    expect(lonely.textContent).toContain('No ferrets of yours.');
    // An agent is running, so no ferret sleeps above the line.
    expect(lonely.querySelector('[data-empty-ferret]')).toBeNull();
    // The door to a new ferret is the list's foot, whatever the list holds (v4's sessions bar ended in "New session").
    expect(lonely.querySelector('[data-ferret-new]')?.getAttribute('href')).toBe('/d/alpha/new');
  });

  it('smoke path 6: every list that shows rows also ends in the new-ferret door, as v4 ended in New session', async () => {
    const root = await draw(listDaemon([FERRETS[0] as FerretSummary]), undefined, null);
    await click(root.querySelector('[data-sbar-filter="all"]'), 'All');
    expect(ids(root).length).toBeGreaterThan(0);
    const door = root.querySelectorAll('[data-ferret-new]');
    expect(door).toHaveLength(1);
    expect(door[0]?.getAttribute('href')).toBe('/d/alpha/new');
    expect(door[0]?.textContent).toBe('+ New ferret');
  });

  it('S-0405 opens on Mine until the device remembers another kind', async () => {
    const person = ferretSummary('pat-1', {
      name: 'pat',
      title: 'Pairing',
      mode: 'interactive',
      folder: '/work/ferretry',
    });
    const daemon = listDaemon([FERRETS[0] as FerretSummary, person]);
    const root = await draw(daemon, undefined, null);
    const pressed = () =>
      [...root.querySelectorAll<HTMLButtonElement>('[data-sbar-filter]')].map(node => [
        node.getAttribute('data-sbar-filter'),
        node.getAttribute('aria-pressed'),
      ]);
    expect(pressed()).toEqual([
      ['interactive', 'true'],
      ['all', 'false'],
      ['auto', 'false'],
    ]);
    await click(root.querySelector('[data-sbar-filter="auto"]'), 'Agents');
    await mounted?.unmount();
    // A new list on the same device opens on the kind it remembered.
    const again = await draw(daemon, undefined, 'keep');
    expect(again.querySelector('[data-sbar-filter="auto"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(ids(again)).toEqual(['hadi-1']);
  });

  it('S-0405 says it is still reading, and says plainly when nothing is running, with a way to start one', async () => {
    const daemon = listDaemon([]);
    let release = (): void => undefined;
    daemon.hold = new Promise<void>(resolve => (release = resolve));
    window.history.pushState(null, '', '/d/alpha/ferrets');
    mounted = await mount(
      <RouterProvider screens={SCREENS}>
        <FerretList client={daemon.client} />
      </RouterProvider>,
    );
    expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe('Reading ferrets…');
    release();
    await settle();
    await click(mounted.container.querySelector('[data-sbar-filter="all"]'), 'All');
    expect(mounted.container.textContent).toContain('No ferrets are running.');
    expect(mounted.container.querySelector('[data-ferret-new]')?.getAttribute('href')).toBe('/d/alpha/new');
    expect(mounted.container.querySelector('[data-ferret-new]')?.textContent).toBe('+ New ferret');
  });

  it('says the read failed, with a Retry that reads again, and says when the rows may be stale', async () => {
    const daemon = listDaemon([FERRETS[0] as FerretSummary]);
    daemon.failWith = new Error('the daemon is unreachable');
    const root = await draw(daemon);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('the daemon is unreachable');
    daemon.failWith = undefined;
    await click(root.querySelector('[role="alert"] button'), 'Retry');
    await click(root.querySelector('[data-sbar-filter="all"]'), 'All');
    expect(ids(root)).toEqual(['hadi-1']);
    daemon.failWith = new Error('gone again');
    await interact(() => daemon.announce('hadi-1'));
    await settle();
    expect(ids(root)).toEqual(['hadi-1']);
    expect(root.querySelector('[data-sbar-stale]')?.textContent).toContain('may be out of date');
  });

  it('S-0405 navigates from a row to the ferret’s chat', async () => {
    const root = await draw(listDaemon(FERRETS), '/d/alpha/ferrets');
    await click(root.querySelector('[data-sbar-filter="all"]'), 'All');
    const row = must(root.querySelector<HTMLAnchorElement>('[data-sbar-session="maryah-1"]'), 'a ferret row');
    expect(row.getAttribute('href')).toBe('/d/alpha/ferrets/maryah-1/chat');
    await click(row, 'a ferret row');
    expect(window.location.pathname).toBe('/d/alpha/ferrets/maryah-1/chat');
    expect(root.querySelector('[data-sbar-session="maryah-1"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('draws nothing where the route names no machine', async () => {
    const root = await draw(listDaemon(FERRETS), '/settings');
    expect(root.querySelector('[data-ferret-list]')).toBeNull();
    expect(root.textContent).toBe('');
  });

  it('navigating to another ferret does not read the list again', async () => {
    const daemon = listDaemon(FERRETS);
    const root = await draw(daemon);
    expect(daemon.reads).toBe(1);
    await click(root.querySelector('[data-sbar-filter="all"]'), 'All');
    await click(root.querySelector('[data-sbar-session="maryah-1"]'), 'a ferret row');
    await click(root.querySelector('[data-sbar-session="nameless"]'), 'a ferret row');
    expect(root.querySelector('[data-sbar-session="nameless"]')?.getAttribute('aria-current')).toBe('page');
    expect(daemon.reads).toBe(1);
  });
});

describe('sub-ferrets, the pin button and density', () => {
  const lead = ferretSummary('lead-1', { name: 'lia', title: 'Lead task', folder: '/work/tree', mode: 'auto' });
  const kid = ferretSummary('kid-1', {
    name: 'kai',
    title: 'Kid task',
    folder: '/work/tree',
    mode: 'auto',
    parent: 'lead-1' as never,
  });

  it('draws a sub-ferret under its parent, collapsed until the chevron is pressed', async () => {
    const root = await draw(listDaemon([lead, kid]), '/d/alpha/ferrets');
    expect(ids(root)).toEqual(['lead-1']);
    const toggle = must(root.querySelector('[data-sbar-branch-toggle]'), 'the chevron');
    expect(toggle.textContent).toBe('1');
    // The group still counts both: a child is a ferret like any other.
    expect(root.querySelector('.fy-sbar__group .fy-sbar__count')?.textContent).toBe('2');
    await click(toggle, 'the chevron');
    expect(ids(root)).toEqual(['lead-1', 'kid-1']);
    expect(
      root.querySelector('[data-sbar-row="lead-1"] .fy-sbar__children [data-sbar-session="kid-1"]'),
    ).not.toBeNull();
    // The nested row says whose helper it is, by the parent's title: the indent alone is easy to miss.
    expect(root.querySelector('[data-sbar-session="kid-1"] [data-sbar-helper-of]')?.textContent).toBe(
      'auto helper of Lead task',
    );
    expect(root.querySelector('[data-sbar-session="lead-1"] [data-sbar-helper-of]')).toBeNull();
    await click(root.querySelector('[data-sbar-branch-toggle]'), 'the chevron');
    expect(ids(root)).toEqual(['lead-1']);
  });

  it('opens the branch by itself when the open ferret is a sub-ferret', async () => {
    const root = await draw(listDaemon([lead, kid]), '/d/alpha/ferrets/kid-1/chat');
    expect(ids(root)).toEqual(['lead-1', 'kid-1']);
    expect(root.querySelector('[data-sbar-session="kid-1"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('pins from the row button through the daemon, and says so when the daemon refuses', async () => {
    const daemon = listDaemon([lead]);
    const asked: string[] = [];
    let refuse = false;
    const client = {
      ...daemon.client,
      call: (async (route: string, ...rest: unknown[]) => {
        if (route.endsWith('/pin') || route.endsWith('/unpin')) {
          asked.push(route);
          if (refuse) throw new Error('only a person may pin');
          return undefined;
        }
        return await (daemon.client.call as (route: string, ...rest: unknown[]) => Promise<unknown>)(route, ...rest);
      }) as typeof daemon.client.call,
    };
    window.history.pushState(null, '', '/d/alpha/ferrets');
    deviceControls().setDeviceControls({ sessionsMode: 'all' });
    mounted = await mount(
      <RouterProvider screens={SCREENS}>
        <FerretList client={client} />
      </RouterProvider>,
    );
    await settle();
    const root = mounted.container;
    await click(root.querySelector('[data-sbar-pin]'), 'the pin button');
    expect(asked).toEqual(['POST /v1/ferrets/:ferretId/pin']);
    expect(daemon.reads).toBeGreaterThan(1);

    refuse = true;
    await click(root.querySelector('[data-sbar-pin]'), 'the pin button');
    expect(pageSays('refused')).toEqual([expect.stringMatching(/ was not (un)?pinned: only a person may pin$/u)]);
  });

  it('marks the list with the device density, full until one was chosen', async () => {
    const root = await draw(listDaemon([lead]), '/d/alpha/ferrets');
    expect(root.querySelector('[data-ferret-list]')?.getAttribute('data-sbar-density')).toBe('full');
    await mounted?.unmount();
    deviceControls().setDeviceControls({ density: 'compact' });
    const compact = await draw(listDaemon([lead]), '/d/alpha/ferrets', 'keep');
    expect(compact.querySelector('[data-ferret-list]')?.getAttribute('data-sbar-density')).toBe('compact');
  });
});

describe('a device that never chose a kind, on a machine of agent-born ferrets', () => {
  // The owner's phone drawer read "Mine 0 · No ferrets of yours." while Find listed every ferret: `sessionsMode` is per device,
  // so the desktop's choice never reached the phone, and most of the fleet is agent-born.
  it('opens on All when Mine is empty, without writing the choice', async () => {
    const root = await draw(listDaemon(FERRETS), undefined, null);
    expect(ids(root).sort()).toEqual(['hadi-1', 'maryah-1', 'nameless']);
    expect(root.querySelector('[data-sbar-filter="all"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(root.textContent).not.toContain('No ferrets of yours.');
    expect(deviceControls().snapshot().device.sessionsMode ?? null).toBeNull();
  });

  it('keeps Mine as soon as the device has a ferret of its own', async () => {
    const person = ferretSummary('pat-1', {
      name: 'pat',
      title: 'Pairing',
      mode: 'interactive',
      folder: '/work/ferretry',
    });
    const root = await draw(listDaemon([...FERRETS, person]), undefined, null);
    expect(ids(root)).toEqual(['pat-1']);
    expect(root.querySelector('[data-sbar-filter="interactive"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a chosen Mine that is empty offers "Show all N ferrets", one tap away', async () => {
    const root = await draw(listDaemon(FERRETS), undefined, 'interactive');
    expect(ids(root)).toEqual([]);
    const button = must(root.querySelector('[data-sbar-show-all]'), 'the Show all button');
    expect(button.textContent).toBe('Show all 3 ferrets');
    await click(button, 'Show all');
    expect(ids(root).sort()).toEqual(['hadi-1', 'maryah-1', 'nameless']);
    expect(root.querySelector('[data-sbar-show-all]')).toBeNull();
  });

  it('offers no button when every kind is empty', async () => {
    const root = await draw(listDaemon([]), undefined, 'interactive');
    expect(root.querySelector('[data-sbar-show-all]')).toBeNull();
  });
});

describe('the ferret list on a page that belongs to no machine', () => {
  // The phone's drawer draws the list for the selected machine on the Daemons page and on device Settings, which have no
  // `/d/<daemon>/` in their address. The list belongs to the machine it is drawn FOR, not to the address bar.
  it('lists the ferrets of the machine it is drawn for, whatever the address says', async () => {
    deviceControls().setDeviceControls({ sessionsMode: 'all' });
    window.history.pushState(null, '', '/');
    mounted = await mount(
      <RouterProvider screens={SCREENS}>
        <WithViewPlace place={{ daemon: 'alpha', machine: 'Alpha' } as never}>
          <FerretList client={listDaemon(FERRETS).client} />
        </WithViewPlace>
      </RouterProvider>,
    );
    await settle();
    expect(ids(mounted.container).sort()).toEqual(['hadi-1', 'maryah-1', 'nameless']);
    // A row opens the ferret on that machine.
    const link = must(mounted.container.querySelector('[data-sbar-session="hadi-1"]'), 'a row');
    expect(link.getAttribute('href') ?? link.querySelector('a')?.getAttribute('href')).toContain('/d/alpha/');
  });

  it('draws nothing when it is drawn for no machine and the address names none', async () => {
    window.history.pushState(null, '', '/');
    mounted = await mount(
      <RouterProvider screens={SCREENS}>
        <FerretList client={listDaemon(FERRETS).client} />
      </RouterProvider>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-ferret-list]')).toBeNull();
  });
});
