import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The Warden's own open machine notices (disk or memory pressure) reach the owner's STATUS, which is what the Warden page and
 * the Home strip read: one read of Asks, so no surface can say "none" while the Inbox holds one.
 */
function world() {
  const fake = fakeKernel({
    config: wardenConfig({ enabled: true, intervalMinutes: 1 }),
    start: '2026-12-20T18:00:00.000Z',
  });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: 'auto', state: 'working' });
  const { asks } = wardenAsks();
  const subsystem = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([], { samples: {} }),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  });
  return { subsystem, asks };
}

describe('the Warden status carries its own open machine notices', () => {
  it('should list an open pressure notice, and drop it once it closes', async () => {
    const w = world();
    should((await w.subsystem.status()).notices).eql([]);
    const ask = await w.asks.raise(
      {
        kind: 'task',
        title: 'The disk is nearly full',
        why: 'Disk: 97% full.',
        raisedBy: 'daemon',
        about: { kind: 'machine' },
      },
      { requestId: 'r1', raiseKey: 'warden:pressure:p1' as never },
    );
    const open = (await w.subsystem.status()).notices;
    should(open).have.length(1);
    should(open?.[0]?.title).equal('The disk is nearly full');
    await w.asks.close(ask, { reason: 'source-gone' }, { requestId: 'c1' });
    should((await w.subsystem.status()).notices).eql([]);
  });
});
