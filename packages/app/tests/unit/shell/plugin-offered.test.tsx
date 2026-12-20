import { describe, expect, test } from 'bun:test';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { usePluginOffered } from '../../../src/shell/app-hooks.ts';
import { mount } from '../../support/dom.ts';

/**
 * `usePluginOffered`: a plugin is offered unless that daemon's inventory says it is OFF, or does not hold it for this
 * device at all (`missing`). Unread, a different build or a refusal still offers it, so nothing blinks away while the
 * inventory loads.
 */

type Standing = { readonly state: 'allowed' } | { readonly state: 'blocked'; readonly reason: string };

function shellWith(listed: boolean, standing: Standing): ShellModel {
  const entry = { id: 'pulls' };
  return {
    runtime: {
      surfaces: [entry],
      listedSurfaces: () => (listed ? [entry] : []),
      standing: () => standing,
      subscribe: () => () => undefined,
      version: () => 0,
    },
  } as unknown as ShellModel;
}

function Probe() {
  return <p data-offered={String(usePluginOffered('d', 'pulls'))} />;
}

async function offered(shell: ShellModel | null): Promise<string | null | undefined> {
  const mounted = await mount(
    <ShellContext.Provider value={shell}>
      <Probe />
    </ShellContext.Provider>,
  );
  const value = mounted.container.querySelector('[data-offered]')?.getAttribute('data-offered');
  await mounted.unmount();
  return value;
}

describe('usePluginOffered', () => {
  test('a plugin the daemon runs is offered', async () => {
    expect(await offered(shellWith(true, { state: 'allowed' }))).toBe('true');
  });

  test('one turned off is not offered', async () => {
    expect(await offered(shellWith(false, { state: 'blocked', reason: 'off' }))).toBe('false');
  });

  test('one absent from the daemon’s inventory for this device is not offered', async () => {
    expect(await offered(shellWith(true, { state: 'blocked', reason: 'missing' }))).toBe('false');
  });

  test('one whose inventory is still unread, or whose build differs, stays offered', async () => {
    expect(await offered(shellWith(true, { state: 'blocked', reason: 'unread' }))).toBe('true');
    expect(await offered(shellWith(true, { state: 'blocked', reason: 'different' }))).toBe('true');
  });

  test('outside a shell it is offered', async () => {
    expect(await offered(null)).toBe('true');
  });
});
