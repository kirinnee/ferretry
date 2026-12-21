import { afterEach, beforeAll, expect, it, spyOn } from 'bun:test';
import { deviceViewHarness, ensureDom, interact, mount, settleUntil } from '@ferretry/app/testing';
import { type ComponentType, Suspense } from 'react';
import { useEffect } from 'react';
import { useFragment } from '@ferretry/app';
import half from '../../../app/index.ts';
import { PublicRegistryController } from '../../../app/features/public/public-registry.ts';

ensureDom();
beforeAll(async () => {
  await import('../../../app/views/public-registry-view.tsx');
});
afterEach(() => document.body.replaceChildren());
const seed = {
  daemonId: `fy_daemon_${'a'.repeat(43)}`,
  daemonUrl: 'https://publisher.example.test',
  registryId: 'public-one',
};
const fragment = `#v1;url=${encodeURIComponent(seed.daemonUrl)};fp=${seed.daemonId};registry=${seed.registryId}`;
const snapshot = { daemons: [] };

for (const address of ['/registry', '/registry/', '/app/registry', '/r%65gistry'])
  it(`takes the public fragment before drawing ${address}`, async () => {
    const seen: unknown[] = [];
    const browse = spyOn(PublicRegistryController.prototype, 'browse').mockImplementation(async value => {
      seen.push(value);
      return { kind: 'failed', problem: { kind: 'gone', sentence: 'This registry is not available.' } };
    });
    const list = spyOn(PublicRegistryController.prototype, 'list').mockResolvedValue([]);
    const harness = deviceViewHarness({
      plugin: 'registry',
      fragments: half.shell.fragments ?? [],
      href: `${address}${fragment}`,
      screens: [{ id: 'registry', path: '/registry' }],
    });
    expect(harness.address()).toBe(address);
    const make = (
      half as unknown as {
        shell: { daemonless: (ports: unknown) => Record<string, ComponentType<{ navigate: (to: string) => void }>> };
      }
    ).shell.daemonless;
    const Screen = make({ daemons: { subscribe: () => () => {}, snapshot: () => snapshot } }).registry!;
    let view: Awaited<ReturnType<typeof mount>> | undefined;
    try {
      view = await mount(
        <harness.Harness place="daemonless" screen="registry">
          <Suspense fallback={null}>
            <Screen navigate={() => {}} />
          </Suspense>
        </harness.Harness>,
      );
      await settleUntil(() => seen.length > 0, 'the public registry read', interact);
      expect(seen).toEqual([seed]);
      expect(harness.address()).toBe(address);
    } finally {
      await view?.unmount();
      browse.mockRestore();
      list.mockRestore();
    }
  });

it('shows the unavailable page when a held public fragment was already taken', async () => {
  const harness = deviceViewHarness({
    plugin: 'registry',
    fragments: half.shell.fragments ?? [],
    href: `/registry${fragment}`,
    screens: [{ id: 'registry', path: '/registry' }],
  });
  const { createPublicRegistryScreen } = await import('../../../app/views/public-registry-view.tsx');
  const Screen = createPublicRegistryScreen({
    daemons: { subscribe: () => () => {}, snapshot: () => snapshot },
  } as never);
  function TakeFirst() {
    const { take } = useFragment('registry');
    useEffect(() => {
      take();
    }, [take]);
    return null;
  }
  const view = await mount(
    <harness.Harness place="daemonless" screen="registry">
      <TakeFirst />
      <Screen
        navigate={() => {}}
        chooseDaemon={async () => undefined}
        params={{}}
        location={() => 'https://app.example.test/registry'}
      />
    </harness.Harness>,
  );
  await settleUntil(
    () => document.body.textContent?.includes('This registry is not available.') === true,
    'the unavailable public page',
    interact,
  );
  await view.unmount();
});
