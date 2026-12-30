import { afterEach, expect, test } from 'bun:test';
import type { ShellModel } from '@ferretry/app';
import { interact, type Mounted, mount, ShellContext } from '@ferretry/app/testing';
import { useListOffline } from '../../../app/features/list/list-offline.tsx';

/**
 * What the ferret list says while its machine has not answered (the list's own words, and the one sentence all three
 * "offline" places share when only the way this device chose gets no answer).
 */

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const listener = new Set<() => void>();
const shell = (way: unknown): ShellModel =>
  ({
    runtime: {
      subscribe: (l: () => void) => {
        listener.add(l);
        return () => listener.delete(l);
      },
      version: () => 0,
      online: () => false,
      daemons: { get: (id: string) => (id === 'd1' ? { daemon: 'd1', machine: 'Nova' } : undefined) },
      retryReads: () => undefined,
      wayShut:
        way === undefined
          ? undefined
          : { of: () => way, subscribe: () => () => undefined, claim: () => () => undefined },
    },
  }) as unknown as ShellModel;

function List() {
  return <>{useListOffline('d1', true)}</>;
}

const afterAway = async (): Promise<void> => {
  // A machine is "away" once it has not answered for 3 s without a break.
  await interact(() => new Promise(resolve => setTimeout(resolve, 3_200)));
};

test('a machine that is really off: the list says it is offline, as before', async () => {
  view = await mount(
    <ShellContext.Provider value={shell(undefined)}>
      <List />
    </ShellContext.Provider>,
  );
  await afterAway();
  expect(view.container.textContent).toContain('Nova is offline. The ferret list can’t be read until it is back.');
});

test('only the chosen way gets no answer: the same sentence as the other lines, and the ferrets show when it answers', async () => {
  view = await mount(
    <ShellContext.Provider
      value={shell({ choice: 'Tunnel only', act: { label: 'Back to Relay', run: () => undefined } })}
    >
      <List />
    </ShellContext.Provider>,
  );
  await afterAway();
  expect(view.container.textContent).toContain(
    'This device can’t reach Nova over “Tunnel only”. Nova may be on: try another way. Its ferrets show when it answers.',
  );
  expect(view.container.textContent).not.toContain('offline');
  expect(view.container.querySelector('button')?.textContent).toBe('Back to Relay');
});
