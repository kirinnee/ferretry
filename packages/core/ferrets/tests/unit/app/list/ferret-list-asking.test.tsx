/**
 * A ferret that just asked a question has no line for its first minute (its first five when its lead can answer it): the list
 * marks its row with who it waits for, from the prompt each just-idle ferret stores.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { deviceControls, type ScreenRef } from '@ferretry/app';
import { RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { FerretList } from '../../../../app/features/list/ferret-list.tsx';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { listDaemon, summary as ferretSummary } from './support.ts';

const SCREENS: readonly ScreenRef[] = [
  { plugin: 'ferrets', id: 'ferrets', path: 'ferrets', label: 'Ferrets' },
  { plugin: 'conversation', id: 'chat', path: 'ferrets/:ferret/chat', label: 'Chat' },
];

let mounted: Mounted | undefined;
beforeEach(() => localStorage.clear());
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.pushState(null, '', '/');
});

/** The list daemon, answering the stored prompt of the ferrets named: they are parked on a permission question. */
const draw = async (parked: readonly string[]): Promise<Element> => {
  const just = new Date().toISOString();
  const daemon = listDaemon([
    ferretSummary('solo', { name: 'ava', title: 'Solo', folder: '/work', state: 'idle', stateAt: just }),
    ferretSummary('boss', { name: 'cleo', title: 'Boss', folder: '/work', state: 'working', stateAt: just }),
    ferretSummary('aide', {
      name: 'finn',
      title: 'Aide',
      folder: '/work',
      state: 'idle',
      stateAt: just,
      parent: 'boss',
    }),
  ]);
  const plain = daemon.client.call;
  const client = {
    ...daemon.client,
    call: (async (route: string, init?: { params?: { ferretId?: string } }) => {
      if (route !== 'GET /v1/ferrets/:ferretId/prompt')
        return await (plain as (r: string, i?: unknown) => Promise<unknown>)(route, init);
      return {
        turnState: parked.includes(init?.params?.ferretId ?? '') ? 'needs-input' : 'your-turn',
        turnStateAt: just,
      };
    }) as LiveFerretsClient['call'],
  } as LiveFerretsClient;
  deviceControls().setDeviceControls({ sessionsMode: 'all', groupNeedsYou: false });
  // The helper's chat is open, so its branch stands open and its row is drawn.
  window.history.pushState(null, '', '/d/alpha/ferrets/aide/chat');
  mounted = await mount(
    <WithAppHooks provided={{}}>
      <RouterProvider screens={SCREENS}>
        <FerretList client={client} />
      </RouterProvider>
    </WithAppHooks>,
  );
  await interact(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return mounted.container;
};

const markOf = (root: Element, id: string): string | null =>
  root.querySelector(`[data-sbar-session="${id}"] [data-sbar-asking]`)?.getAttribute('data-sbar-asking') ?? null;

describe('the ferret list over a question just asked', () => {
  it('marks a parked ferret as waiting for you, and a parked helper as waiting for its lead', async () => {
    const root = await draw(['solo', 'aide']);
    expect(markOf(root, 'solo')).toBe('you');
    expect(markOf(root, 'aide')).toBe('lead');
    expect(markOf(root, 'boss')).toBeNull();
  });

  it('marks nothing when no ferret is parked', async () => {
    const root = await draw([]);
    expect(must(root.querySelector('[data-sbar-session="solo"]'), 'the row')).not.toBeNull();
    expect(root.querySelector('[data-sbar-asking]')).toBeNull();
  });
});
