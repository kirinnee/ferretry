import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

test('an older host without the loop read still sweeps normally', async () => {
  const fake = fakeKernel({ config: wardenConfig() });
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    ferrets: new FakeFerrets(),
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
  });
  const view = await subsystem.run(false);
  expect(view.anomalies).toEqual([]);
  expect(typeof view.sweptAt).toBe('string');
});
