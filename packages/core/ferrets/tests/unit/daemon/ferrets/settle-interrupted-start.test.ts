import { expect, test } from 'bun:test';
import { T0 } from '../../../../contract/testing/index.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { additivesFixture } from './additives-fixture.ts';

/**
 * A restart cut a start off and the interrupted-launch pass proved its pane gone. The REGISTRY record is what a message to
 * the ferret reads, so it is settled `stopped` too; a start this process made since the boot is never touched.
 */
const BOOT = Date.parse(T0) + 1_000;

test('a start left `starting` by a restart is settled stopped', async () => {
  const base = additivesFixture({ state: 'starting' });
  const service = new FerretsService(base.registry, base.tokens, base.ports);

  await service.settleInterruptedStart(base.id, BOOT);

  expect(base.registry.get(base.id)?.state).toBe('stopped');
});

test('a start this process began after the boot is left as it is', async () => {
  const base = additivesFixture({ state: 'starting' });
  const service = new FerretsService(base.registry, base.tokens, base.ports);

  await service.settleInterruptedStart(base.id, Date.parse(T0) - 1_000);

  expect(base.registry.get(base.id)?.state).toBe('starting');
});

test('a ferret that is working, or already stopped, is left as it is', async () => {
  for (const state of ['working', 'stopped'] as const) {
    const base = additivesFixture({ state });
    const service = new FerretsService(base.registry, base.tokens, base.ports);

    await service.settleInterruptedStart(base.id, BOOT);

    expect(base.registry.get(base.id)?.state).toBe(state);
  }
});
