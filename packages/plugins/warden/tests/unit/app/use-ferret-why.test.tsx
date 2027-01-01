/**
 * `useFerretWhy`: one read that fails is a blip and the last chip stays; two in a row and the chip is stale, so it clears;
 * the next good read brings it back. The clock is the test's own (`manualEvery`), so nothing sleeps.
 */
import { interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { useFerretWhy } from '../../../app/features/warden/use-ferret-why.ts';
import { manualEvery } from '../../support/app/manual-every.ts';

const MINE = 'mvuc7tsf-0c3d50df';

const stoppedFerret = {
  id: MINE,
  name: 'denisha',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work/a',
  state: 'stopped',
  createdAt: '2026-11-07T00:00:00.000Z',
  stateAt: '2026-11-07T00:00:00.000Z',
};
const byYou = {
  causes: [{ at: '2026-12-19T11:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, reason: 'night', bootId: 'b' }],
};

/** A daemon that answers while `up()` and refuses while it is not. */
const flaky = (up: () => boolean): PluginClient =>
  ({
    call: async (route: string) => {
      if (!up()) throw new Error('refused');
      return route === 'GET /v1/ferrets/:ferretId' ? stoppedFerret : byYou;
    },
    subscribe: () => () => undefined,
  }) as unknown as PluginClient;

const visible = (): boolean => false;

function Probe({
  client,
  every,
}: {
  readonly client: PluginClient;
  readonly every: ReturnType<typeof manualEvery>['every'];
}) {
  const why = useFerretWhy(client, MINE, { every, isHidden: visible });
  return <output>{why === null ? 'none' : why.chip.label}</output>;
}

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

describe('useFerretWhy when the daemon stops answering', () => {
  it('keeps the chip through one failed read and clears it after two in a row', async () => {
    let up = true;
    const clock = manualEvery();
    const view = await mount(<Probe client={flaky(() => up)} every={clock.every} />);
    await settle();
    expect(view.container.textContent).toBe('Stopped by you');

    up = false;
    clock.fire();
    await settle();
    expect(view.container.textContent, 'one blip keeps the chip').toBe('Stopped by you');

    clock.fire();
    await settle();
    expect(view.container.textContent, 'two failed reads in a row clear it').toBe('none');
    await view.unmount();
  });

  it('counts failures in a row: a good read between two bad ones keeps the chip, and a good read brings it back', async () => {
    let up = true;
    const clock = manualEvery();
    const view = await mount(<Probe client={flaky(() => up)} every={clock.every} />);
    await settle();

    up = false;
    clock.fire();
    await settle();
    up = true;
    clock.fire();
    await settle();
    up = false;
    clock.fire();
    await settle();
    expect(view.container.textContent, 'bad, good, bad is never two in a row').toBe('Stopped by you');

    clock.fire();
    await settle();
    expect(view.container.textContent).toBe('none');

    up = true;
    clock.fire();
    await settle();
    expect(view.container.textContent).toBe('Stopped by you');
    await view.unmount();
  });
});
