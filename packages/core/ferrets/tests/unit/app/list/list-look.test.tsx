// The last round of the list review (N1–N4): what the list does while a full read is pending, when an answer to "Show all"
// is too late, whose rows the polled and the kept list are, and the picture of a locked list with nothing saved.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { createElement as h } from 'react';
import { deviceControls } from '@ferretry/app';
import {
  installManualClock,
  type ManualClock,
  RouterProvider,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import { usePolledList } from '../../../../app/features/list/use-polled-list.ts';
import { type FakeSync, fakeSync } from './fake-sync.ts';
import { type ListDaemon, listDaemon, summary } from './support.ts';
import { interact, mount } from '../support/dom.ts';
import { staleMarkGrace } from '@ferretry/app/ui';
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});
const running = summary('running', { state: 'working' });
const stopped = (id: string) => summary(id, { state: 'stopped' });
const screen = [{ plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' }];
const rowIds = (root: ParentNode) =>
  [...root.querySelectorAll('[data-sbar-session]')].map(node => node.getAttribute('data-sbar-session'));

// A timer the list owns (the pointer hold, the "may be missing" line) runs on a clock the test moves, never on a real wait.
let clock: ManualClock | undefined;
afterEach(() => {
  clock?.restore();
  clock = undefined;
});
const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const tree = (fake: FakeSync, daemon: ListDaemon) => (
  <WithAppHooks provided={{}} sync={() => fake.sync}>
    <RouterProvider screens={screen}>
      <WithViewPlace place={{ daemon: 'alpha', machine: 'Laptop' } as never}>
        <FerretList client={daemon.client} />
      </WithViewPlace>
    </RouterProvider>
  </WithAppHooks>
);

async function draw(fake: FakeSync, daemon: ListDaemon) {
  localStorage.clear();
  deviceControls().setDeviceControls({ sessionsMode: 'all', showStopped: true, density: null });
  window.history.pushState(null, '', '/d/alpha/ferrets');
  const mounted = await mount(tree(fake, daemon));
  await settle();
  return mounted;
}

test('a locked drawer list without a saved copy offers Unlock', async () => {
  const fake = fakeSync();
  fake.setLink('locked');
  const view = await draw(fake, listDaemon([]));
  try {
    const unlock = view.container.querySelector<HTMLButtonElement>('[data-sbar-unlock]');
    expect(unlock?.textContent).toBe('Unlock');
    await interact(() => unlock?.click());
    expect(fake.calls.unlock).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('an offline cold open still draws a saved window when the full read fails', async () => {
  const fake = fakeSync();
  fake.setFleet([running], { status: 'stale', asOf: 5000, more: true });
  fake.setLink('waiting');
  const daemon = listDaemon([]);
  daemon.failWith = new Error('Offline');
  const view = await draw(fake, daemon);
  try {
    expect(daemon.reads).toBe(1);
    expect(rowIds(view.container)).toContain(running.id);
  } finally {
    await view.unmount();
  }
});

test('Show all fills 300 rows and drops a removed row once the live window is whole', async () => {
  const fake = fakeSync();
  const all = [running, ...Array.from({ length: 299 }, (_, index) => stopped(`stopped-${index}`))];
  const firstPage = all.slice(0, 50);
  fake.setFleet(firstPage, { more: true });
  const daemon = listDaemon(all);
  const view = await draw(fake, daemon);
  try {
    const button = view.container.querySelector<HTMLButtonElement>('[data-sbar-load-older]');
    expect(button?.textContent).toBe('Show all');
    await interact(() => button?.click());
    await settle();
    expect(rowIds(view.container)).toHaveLength(300);
    const current = all.slice(0, -1);
    await interact(() => fake.setFleet(current, { more: false }));
    expect(rowIds(view.container)).toHaveLength(299);
    expect(rowIds(view.container)).not.toContain('stopped-298');
  } finally {
    await view.unmount();
  }
});

test('the polled list releases the last answer when its client changes', async () => {
  const first = listDaemon([running]);
  const second = listDaemon([]);
  second.failWith = new Error('Offline');
  function Probe({ daemon }: { readonly daemon: ListDaemon }) {
    const { read } = usePolledList(daemon.client, true);
    return h('p', {}, read.kind === 'ready' ? read.ferrets.map(row => row.id).join(',') : read.kind);
  }
  const view = await mount(h(Probe, { daemon: first }));
  try {
    await settle();
    expect(view.container.textContent).toBe('running');
    await view.render(h(Probe, { daemon: second }));
    await settle();
    expect(view.container.textContent).toBe('failed');
  } finally {
    await view.unmount();
  }
});

test('a pointer released outside the list does not keep new rows hidden', async () => {
  const fake = fakeSync();
  fake.setFleet([running]);
  clock = installManualClock();
  const view = await draw(fake, listDaemon([]));
  try {
    const list = view.container.querySelector('.fy-sbar__list');
    expect(list === null).toBe(false);
    await interact(() => list?.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await interact(() => document.body.dispatchEvent(new Event('pointerup', { bubbles: true })));
    await interact(() => fake.setFleet([running, { ...running, id: 'new-running' } as typeof running]));
    await interact(() => clock?.advance(700));
    expect(rowIds(view.container)).toContain('new-running');
  } finally {
    await view.unmount();
  }
});

test('the saved overflow rows show while the full read is still pending', async () => {
  const fake = fakeSync();
  fake.setFleet([running], { status: 'stale', asOf: 5000, more: true });
  fake.setLink('waiting');
  const daemon = listDaemon([]);
  const pending = Promise.withResolvers<void>();
  daemon.hold = pending.promise;
  const view = await draw(fake, daemon);
  try {
    expect(daemon.reads).toBe(1);
    expect(rowIds(view.container)).toContain(running.id);
    expect(view.container.textContent).toContain('As of');
    expect(view.container.textContent).toContain('Older or other ferrets may be missing.');
  } finally {
    await view.unmount();
    pending.resolve();
  }
});

test('a Show all answer started before a whole window cannot populate a later truncated window', async () => {
  const fake = fakeSync();
  const current = [running, stopped('current')];
  const daemon = listDaemon([...current, stopped('deleted')]);
  const pending = Promise.withResolvers<void>();
  daemon.hold = pending.promise;
  fake.setFleet(current, { more: true });
  const view = await draw(fake, daemon);
  try {
    await interact(() => view.container.querySelector<HTMLButtonElement>('[data-sbar-load-older]')?.click());
    expect(daemon.reads).toBe(1);
    await interact(() => fake.setFleet(current, { more: false }));
    await interact(() => fake.setFleet(current, { more: true }));
    pending.resolve();
    await settle();
    expect(rowIds(view.container)).not.toContain('deleted');
  } finally {
    await view.unmount();
    pending.resolve();
  }
});

test('the real list clears old polled rows during a same-machine client replacement', async () => {
  const fake = fakeSync();
  fake.setMode('polled');
  const original = listDaemon([running]);
  const replacement = listDaemon([]);
  const pending = Promise.withResolvers<void>();
  replacement.hold = pending.promise;
  const view = await draw(fake, original);
  try {
    expect(rowIds(view.container)).toEqual([running.id]);
    await view.render(tree(fake, replacement));
    await settle();
    expect(replacement.reads).toBe(1);
    expect(rowIds(view.container)).toEqual([]);
  } finally {
    await view.unmount();
    pending.resolve();
  }
});

test('a polled list drops its old rows when the mounted store reports a wipe, and asks again', async () => {
  const fake = fakeSync();
  fake.setMode('polled');
  const daemon = listDaemon([running]);
  const view = await draw(fake, daemon);
  try {
    expect(rowIds(view.container)).toEqual([running.id]);
    const pending = Promise.withResolvers<void>();
    daemon.hold = pending.promise;
    const reads = daemon.reads;
    await interact(() => fake.put('fleet:rows', { generation: 1, status: 'loading' }));
    expect(rowIds(view.container)).toEqual([]);
    expect(daemon.reads).toBe(reads + 1);
    pending.resolve();
    await settle();
    expect(rowIds(view.container)).toEqual([running.id]);
  } finally {
    await view.unmount();
  }
});

test('on a live link the window rows show at once, and the line that some may be missing waits a second', async () => {
  const fake = fakeSync();
  fake.setFleet([running], { more: true });
  const daemon = listDaemon([]);
  const pending = Promise.withResolvers<void>();
  daemon.hold = pending.promise;
  clock = installManualClock();
  const view = await draw(fake, daemon);
  try {
    expect(rowIds(view.container)).toContain(running.id);
    expect(view.container.querySelector('[data-sbar-partial]')).toBeNull();
    expect(view.container.querySelector('[data-sbar-older]')).toBeNull();
    await interact(() => clock?.advance(1_100));
    expect(view.container.querySelector('[data-sbar-partial]')).not.toBeNull();
    expect(view.container.textContent).not.toContain('Can’t reach');
    pending.resolve();
    await settle();
    expect(view.container.querySelector('[data-sbar-partial]')).toBeNull();
  } finally {
    await view.unmount();
    pending.resolve();
  }
});
