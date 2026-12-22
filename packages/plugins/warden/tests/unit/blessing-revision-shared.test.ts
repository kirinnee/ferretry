import { expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import features from '../../daemon/generated/features.ts';
import { createWardenShared } from '../../daemon/features/shared.ts';
import { StateWardenStateStore } from '../../daemon/adapters/state-store.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

test('a sweep that rewrites the blessings moves the revision the disk guard compares', async () => {
  const fake = fakeKernel({ config: wardenConfig() });
  const context = createWardenShared({
    kernel: fake.kernel,
    ferrets: new FakeFerrets(),
    conversation: fakeConversation(),
    asks: wardenAsks().asks,
    usage: () => undefined,
    board: () => undefined,
  } as never) as any;
  for (const feature of features) (feature as any).register(context);
  const store = new StateWardenStateStore(fake.kernel.state);
  await store.write({
    blessings: {
      gone: {
        sessionId: 'gone',
        kinds: ['unattended_question'],
        status: 'awaiting_user',
        blessedAt: '2020-01-01T00:00:00.000Z',
        expiresAt: '2020-01-01T01:00:00.000Z',
        by: 'warden',
      },
    },
  } as never);
  const seen = async () => Object.keys(((await store.read()) as any).blessings ?? {});
  const before = context.late.service.blessingRevision();
  await context.late.loop.run(false);
  const after = context.late.service.blessingRevision();
  expect(await seen()).toEqual([]);
  expect(after).toBeGreaterThan(before);
});
