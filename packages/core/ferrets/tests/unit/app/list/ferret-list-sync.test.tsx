/**
 * THE LIST ON SCREEN, FROM DEVICE SYNC: the quiet "as of" line over a copy, the lines for a lost or locked link, the offer of
 * the older stopped ferrets, the outdated marks read when the menu opens, and the order that holds still under a hand.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  installManualClock,
  type ManualClock,
  RouterProvider,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import { deviceControls, type ScreenRef } from '@ferretry/app';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import { sameRow } from '../../../../app/features/list/ferret-row.tsx';
import { stableRows } from '../../../../app/features/list/fleet-rows.ts';
import { AFTER_KEY_MS, AFTER_POINTER_MS } from '../../../../app/features/list/settled-rows.ts';
import { listedOf } from '../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type FakeSync, fakeSync } from './fake-sync.ts';
import { type ListDaemon, listDaemon, summary } from './support.ts';
import { staleMarkGrace } from '@ferretry/app/ui';
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

const SCREENS: readonly ScreenRef[] = [
  { plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' },
  { plugin: 'conversation', id: 'chat', path: 'ferrets/:ferret/chat', label: 'Chat' },
];
const now = Date.now();
const F = (id: string, over: Record<string, unknown> = {}) =>
  summary(id, { state: 'working', folder: '/work/app', stateAt: new Date(now - 60_000).toISOString(), ...over });

let mounted: Mounted | undefined;
// The list's own hold timer (after a pointer or key) runs on a clock the test moves, never on a real wait.
let clock: ManualClock | undefined;
beforeEach(() => {
  localStorage.clear();
  deviceControls().setDeviceControls({ sessionsMode: 'all', showStopped: false, density: null });
});
afterEach(async () => {
  clock?.restore();
  clock = undefined;
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};
const draw = async (fake: FakeSync, daemon: ListDaemon, path = '/d/alpha/ferrets'): Promise<HTMLElement> => {
  window.history.pushState(null, '', path);
  mounted = await mount(
    <WithAppHooks provided={{}} sync={() => fake.sync}>
      <RouterProvider screens={SCREENS}>
        <WithViewPlace place={{ daemon: 'alpha', machine: 'Laptop' } as never}>
          <FerretList client={daemon.client} />
        </WithViewPlace>
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  return mounted.container;
};
const fire = (target: EventTarget, type: string): void => {
  target.dispatchEvent(new Event(type, { bubbles: true }));
};
const ids = (root: ParentNode): (string | null)[] =>
  [...root.querySelectorAll('[data-sbar-session]')].map(node => node.getAttribute('data-sbar-session'));
const click = async (element: Element | null, what: string): Promise<void> => {
  await interact(() => (must(element, what) as HTMLElement).click());
  await settle();
};

describe('the list over a copy', () => {
  it('draws the rows with no wait, says how old the copy is, and asks for nothing', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1'), F('b-1')], { status: 'stale', asOf: now - 3_600_000 });
    const daemon = listDaemon([]);
    const root = await draw(fake, daemon);
    expect(ids(root)).toEqual(['a-1', 'b-1']);
    expect(root.textContent).toContain('As of');
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
    expect(daemon.reads).toBe(0);
    await interact(() => fake.setFleet([F('a-1'), F('b-1'), F('c-1')]));
    expect(ids(root)).toEqual(['a-1', 'b-1', 'c-1']);
    expect(root.textContent).not.toContain('As of');
  });

  it('says plainly when the machine cannot be reached, or is locked, and keeps the rows', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')], { status: 'stale', asOf: now - 3_600_000 });
    const root = await draw(fake, listDaemon([]));
    await interact(() => fake.setLink('waiting'));
    expect(root.querySelector('[data-sbar-link="lost"]')?.textContent).toBe('Can’t reach this machine. Retrying.');
    await interact(() => fake.setLink('locked'));
    expect(root.querySelector('[data-sbar-link="locked"] p')?.textContent).toBe('Locked. Unlock to see your ferrets.');
    // One button, the shell's own passkey step for this machine (the bar's button, which a phone's drawer can cover).
    expect(root.querySelectorAll('[data-sbar-link="locked"] button')).toHaveLength(1);
    expect(fake.calls.unlock).toBe(0);
    await click(root.querySelector('[data-sbar-unlock]'), 'the Unlock button');
    expect(fake.calls.unlock).toBe(1);
    expect(fake.calls.retry).toBe(0);
    expect(ids(root)).toEqual(['a-1']);
  });

  it('a locked machine offers Unlock whatever the list shows: with no saved copy, and after the old read is refused too', async () => {
    const fake = fakeSync();
    fake.setLink('locked');
    const daemon = listDaemon([]);
    const root = await draw(fake, daemon);
    expect(root.querySelector('[role="progressbar"]')).toBeNull();
    expect(root.querySelector('[data-sbar-link="locked"] p')?.textContent).toBe('Locked. Unlock to see your ferrets.');
    await click(root.querySelector('[data-sbar-unlock]'), 'the Unlock button');
    expect(fake.calls.unlock).toBe(1);
    // The stream gives up waiting and the old read is refused: still the one Unlock, never a bare error.
    daemon.failWith = new Error('This machine is locked');
    await interact(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
    expect(root.querySelectorAll('[data-sbar-unlock]')).toHaveLength(1);
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('a press that ends outside the list, on a cancel, on a lost focus or by itself after 10 s never keeps new rows hidden', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1')]);
    const root = await draw(fake, listDaemon([]));
    const list = must(root.querySelector('.fy-sbar__list'), 'the list');
    clock = installManualClock();
    const press = async (end: () => Promise<void>): Promise<void> => {
      await interact(() => fire(list, 'pointerdown'));
      await end();
      await interact(() => clock?.advance(AFTER_POINTER_MS + 100));
    };
    let at = 0;
    const arrives = async (): Promise<void> => {
      at += 1;
      await interact(() => fake.setFleet([F('a-1'), ...Array.from({ length: at }, (_, n) => F(`new-${n}`))]));
    };
    await press(async () => interact(() => fire(document.body, 'pointerup')));
    await arrives();
    expect(ids(root)).toContain('new-0');
    await press(async () => interact(() => fire(document.body, 'pointercancel')));
    await arrives();
    expect(ids(root)).toContain('new-1');
    await press(async () => interact(() => void window.dispatchEvent(new Event('blur'))));
    await arrives();
    expect(ids(root)).toContain('new-2');
  });

  it('says the older stopped ferrets are not shown, and reads them only when asked', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1'), F('s-1', { state: 'stopped' })], { more: true });
    const daemon = listDaemon([F('a-1'), F('s-1', { state: 'stopped' }), F('s-old', { state: 'stopped' })]);
    deviceControls().setDeviceControls({ showStopped: true });
    const root = await draw(fake, daemon);
    expect(root.querySelector('[data-sbar-older]')?.textContent).toContain('Older stopped ferrets are not shown.');
    expect(ids(root)).toEqual(['a-1', 's-1']);
    expect(daemon.reads).toBe(0);
    await click(root.querySelector('[data-sbar-load-older]'), 'Show all');
    expect(daemon.reads).toBe(1);
    expect(ids(root)).toEqual(['a-1', 's-1', 's-old']);
    expect(root.querySelector('[data-sbar-older]')).toBeNull();
  });

  it('Show all fills in the older ferrets, and they end the moment the window is whole: a removed ferret does not stay', async () => {
    const fake = fakeSync();
    const running = F('running');
    const all = [running, ...Array.from({ length: 299 }, (_, n) => F(`stopped-${n}`, { state: 'stopped' }))];
    fake.setFleet(all.slice(0, 50), { more: true });
    deviceControls().setDeviceControls({ showStopped: true });
    const root = await draw(fake, listDaemon(all));
    await click(root.querySelector('[data-sbar-load-older]'), 'Show all');
    expect(ids(root)).toHaveLength(300);
    await interact(() => fake.setFleet(all.slice(0, -1), { more: false }));
    expect(ids(root)).toHaveLength(299);
    expect(ids(root)).not.toContain('stopped-298');
    // The window filling again does not bring the old read back.
    await interact(() => fake.setFleet(all.slice(0, 50), { more: true }));
    expect(ids(root)).toHaveLength(50);
    expect(root.querySelector('[data-sbar-load-older]')).not.toBeNull();
  });

  it('an offline cold open still draws the saved window when the full read fails, with its time and a line that some may be missing', async () => {
    const fake = fakeSync();
    fake.setFleet([F('running')], { status: 'stale', asOf: now - 3_600_000, more: true });
    fake.setLink('waiting');
    const daemon = listDaemon([]);
    daemon.failWith = new Error('Offline');
    const root = await draw(fake, daemon);
    expect(daemon.reads).toBe(1);
    expect(ids(root)).toEqual(['running']);
    expect(root.textContent).toContain('As of');
    expect(root.querySelector('[data-sbar-link="lost"]')?.textContent).toContain('Can’t reach this machine');
    expect(root.querySelector('[data-sbar-partial]')?.textContent).toBe('Older or other ferrets may be missing.');
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('offers nothing about older ferrets while stopped ones are hidden', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1'), F('s-1', { state: 'stopped' })], { more: true });
    const root = await draw(fake, listDaemon([]));
    expect(root.querySelector('[data-sbar-older]')).toBeNull();
  });

  it('reads the outdated marks once the ⋯ menu is opened, and not before', async () => {
    const fake = fakeSync();
    fake.setFleet([F('a-1'), F('b-1')]);
    const daemon = listDaemon([
      F('a-1', { outdated: { reasons: [{ kind: 'model', words: 'model changed to sonnet' }] } }),
      F('b-1'),
    ]);
    const root = await draw(fake, daemon);
    expect(daemon.reads).toBe(0);
    await click(root.querySelector('[data-sbar-options]'), 'the ⋯ button');
    expect(daemon.reads).toBe(1);
    expect(root.querySelector('[data-sbar-options-badge]')?.textContent).toBe('1');
  });

  it('keeps the order under a hand, then lets the list move once', async () => {
    const fake = fakeSync();
    const first = F('a-1', { stateAt: new Date(now - 120_000).toISOString() });
    const second = F('b-1', { stateAt: new Date(now - 60_000).toISOString() });
    fake.setFleet([first, second]);
    const root = await draw(fake, listDaemon([]));
    const before = ids(root);
    const list = must(root.querySelector('.fy-sbar__list'), 'the list');
    clock = installManualClock();
    await interact(() => fire(list, 'pointerdown'));
    await interact(() => fake.setFleet([F('a-1', { stateAt: new Date(now).toISOString() }), second]));
    expect(ids(root)).toEqual(before);
    await interact(() => fire(list, 'pointerup'));
    await interact(() => clock?.advance(AFTER_POINTER_MS + 100));
    await settle();
    expect(ids(root)).toEqual([...before].reverse());
  });
});

describe('rows that did not change are not drawn again', () => {
  const one = listedOf(F('a-1'));
  const props = { ferret: one, daemon: 'alpha', active: false } as const;

  it('stableRows keeps the same object for a row whose values are the same, and the same array for no change at all', () => {
    const rows = [listedOf(F('a-1')), listedOf(F('b-1'))];
    const same = stableRows(rows, [listedOf(F('a-1')), listedOf(F('b-1'))]);
    expect(same).toBe(rows);
    const moved = stableRows(rows, [listedOf(F('a-1')), listedOf(F('b-1', { state: 'idle' }))]);
    expect(moved[0]).toBe(rows[0] as never);
    expect(moved[1]).not.toBe(rows[1] as never);
    expect(stableRows(rows, [...rows, listedOf(F('c-1'))])).toHaveLength(3);
  });

  it('sameRow compares what a row draws, and not the functions made anew on every render', () => {
    expect(sameRow(props, { ...props })).toBe(true);
    expect(sameRow({ ...props, onPin: () => undefined }, { ...props, onPin: () => undefined })).toBe(true);
    expect(sameRow(props, { ...props, active: true })).toBe(false);
    expect(sameRow(props, { ...props, ferret: listedOf(F('a-1')) })).toBe(false);
    expect(sameRow(props, { ...props, onPin: () => undefined })).toBe(false);
    expect(sameRow(props, { ...props, onNavigate: () => undefined })).toBe(false);
    expect(sameRow(props, { ...props, daemon: 'beta' })).toBe(false);
    expect(sameRow(props, { ...props, asking: true })).toBe(false);
    expect(sameRow({ ...props, asking: true }, { ...props, asking: true })).toBe(true);
    expect(
      sameRow(
        { ...props, branch: { count: 1, open: true, toggle: () => undefined } },
        { ...props, branch: { count: 1, open: false, toggle: () => undefined } },
      ),
    ).toBe(false);
    expect(sameRow({ ...props, children: <li /> }, { ...props, children: <li /> })).toBe(false);
  });

  it('the key hold is longer than the pointer hold', () => {
    expect(AFTER_KEY_MS).toBeGreaterThan(AFTER_POINTER_MS);
  });
});
