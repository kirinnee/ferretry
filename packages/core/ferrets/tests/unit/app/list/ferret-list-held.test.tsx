/**
 * THE LIST'S HELD ROWS. A reopened list draws the rows this device holds before the daemon answers. "As of 3:42 PM" is
 * said only while those rows are older than ten seconds and nothing live has landed; a young held body, and a live one,
 * say nothing.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { staleMarkGrace } from '@ferretry/app/ui';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import { RouterProvider } from '@ferretry/app/testing';
import type { ScreenRef } from '@ferretry/app';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { type ListDaemon, listDaemon, summary } from './support.ts';

const SCREENS: readonly ScreenRef[] = [
  { plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' },
  { plugin: 'conversation', id: 'chat', path: 'ferrets/:ferret/chat', label: 'Chat' },
];

let mounted: Mounted | undefined;
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const draw = async (daemon: ListDaemon): Promise<HTMLElement> => {
  window.history.pushState(null, '', '/d/alpha/ferrets/a/chat');
  mounted = await mount(
    <RouterProvider screens={SCREENS}>
      <FerretList client={daemon.client} />
    </RouterProvider>,
  );
  await settle();
  return mounted.container;
};

/** A store whose one saved list is `ageMs` old, as the store stamps it. */
const storeHolding = async (ageMs: number) => {
  const store = memoryHeldStore({ now: () => Date.now() - ageMs });
  await draw(listDaemon([summary('a')], { store }));
  await mounted?.unmount();
  mounted = undefined;
  return store;
};

/** A reopen whose daemon has not answered yet. */
const reopen = async (store: Awaited<ReturnType<typeof storeHolding>>): Promise<[HTMLElement, () => void]> => {
  const daemon = listDaemon([summary('a')], { store });
  let release = (): void => undefined;
  daemon.hold = new Promise<void>(resolve => (release = resolve));
  const root = await draw(daemon);
  return [
    root,
    () => {
      daemon.hold = undefined;
      release();
    },
  ];
};

describe('the ferret list over held rows', () => {
  it('draws a held list at once and says when the device last saw it, while the daemon has not answered', async () => {
    const [root] = await reopen(await storeHolding(60_000));
    expect(root.querySelector('[data-ferret-list]')).not.toBeNull();
    expect(root.textContent).not.toContain('Reading ferrets…');
    expect(root.querySelector('[data-stale-mark]')?.textContent).toMatch(/^As of /);
  });

  it('says nothing about a held list younger than ten seconds', async () => {
    const [root] = await reopen(await storeHolding(9_000));
    expect(root.querySelector('[data-ferret-list]')).not.toBeNull();
    expect(root.querySelector('[data-stale-mark]')).toBeNull();
  });

  it('takes the mark off when the live answer lands', async () => {
    const [root, release] = await reopen(await storeHolding(60_000));
    expect(root.querySelector('[data-stale-mark]')).not.toBeNull();
    await interact(release);
    await settle();
    expect(root.querySelector('[data-stale-mark]')).toBeNull();
    expect(root.querySelector('[data-ferret-list]')).not.toBeNull();
  });
});
