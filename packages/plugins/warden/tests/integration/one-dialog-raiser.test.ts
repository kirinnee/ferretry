import { NETWORKS, providerNetwork } from '../support/offline.ts';
import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * One wait is ONE Inbox item, through the REAL Warden subsystem (its production registration, no fake wiring): a ferret the owner
 * drives sits on a menu no rule knows; Conversation's ask for that very dialog is open, or it is not, or Asks cannot be read.
 */

const DIALOG_TICK = 10_000;
const PLAN = {
  id: 'dlg-plan-0000001',
  harness: 'claude',
  kind: 'plan-approval',
  title: 'Ready to code?',
  options: [
    { number: 1, label: 'Yes, and auto-accept edits', grantsTrust: false },
    { number: 2, label: 'No, keep planning', grantsTrust: false },
  ],
  escape: 'cancel',
};

function world(options: { readonly network?: (typeof NETWORKS)[number]; readonly screen?: boolean } = {}) {
  const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-19T18:00:00.000Z' });
  if (options.network !== undefined) Object.assign(fake.kernel, { fetch: providerNetwork(options.network) });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: 'interactive', state: 'idle' });
  if (options.screen !== false) ferrets.setPrompt(ferretId('f1'), { dialog: PLAN } as never);
  const rig = wardenAsks();
  const state = { unreadable: false };
  // Asks that cannot be read: every search of a ferret's board fails (the Warden's own raise by key still works).
  const asks = new Proxy(rig.asks, {
    get: (target, property) => {
      if (property === 'find')
        return async (query: Parameters<AsksApiV2['find']>[0]) => {
          if (state.unreadable && query.in !== undefined) throw new Error('asks is not readable');
          return await target.find(query);
        };
      const value = Reflect.get(target, property) as unknown;
      return value instanceof Function ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as AsksApiV2;
  const disarm = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation(),
    asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([]),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  }).arm();
  return {
    state,
    /** Conversation raises its ask for the wait on prompt `promptId` under the key it writes. */
    conversationAsks: async (promptId: string) =>
      await rig.store.view('conversation').raise(
        {
          kind: 'task',
          title: 'F1 is waiting on an answer to a dialog',
          why: 'Answer it in its console.',
          raisedBy: 'daemon',
          urgency: 2,
          about: { kind: 'ferret', ref: 'f1' },
          from: 'f1',
        },
        {
          requestId: 'c-raise',
          raiseKey: `conversation.prompt:p:dialog:${'a'.repeat(40)}:${promptId}`,
        },
      ),
    /** A Warden notice an earlier run left for an older dialog of the ferret (this run remembers nothing of it). */
    olderNotice: async () =>
      await rig.asks.raise(
        {
          kind: 'notice',
          title: 'f1 is waiting on an older prompt',
          why: 'It waited.',
          raisedBy: 'daemon',
          urgency: 1,
          about: { kind: 'ferret', ref: 'f1' },
        },
        { requestId: 'w-older', raiseKey: 'f.f1.warden-dialog:dlg-older-00001' },
      ),
    look: async (looks = 1): Promise<void> => {
      for (let at = 0; at < looks; at += 1) {
        await fake.clock.advance(DIALOG_TICK);
        for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    /** What the owner's Inbox holds for the ferret: each open ask and who raised it. */
    inbox: async (): Promise<readonly string[]> =>
      (await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).map(ask => ask.raiser ?? '?'),
    stop: () => (disarm as undefined | (() => void))?.(),
  };
}

describe('one dialog wait is one Inbox item, through the real Warden registration', () => {
  it('should leave only Conversation’s item while its ask for this dialog is open', async () => {
    // Arrange
    const w = world();
    await w.conversationAsks(PLAN.id);

    // Act
    await w.look(4);

    // Assert
    should(await w.inbox()).eql(['conversation']);
    w.stop();
  });

  it('should leave the Warden’s one item when Conversation has none', async () => {
    // Arrange
    const w = world();

    // Act
    await w.look(4);

    // Assert
    should(await w.inbox()).eql(['warden']);
    w.stop();
  });

  it('should give the wait the Warden’s item when Conversation’s ask is for ANOTHER dialog', async () => {
    // Arrange
    const w = world();
    await w.conversationAsks('some-earlier-dialog');

    // Act
    await w.look(4);

    // Assert
    should([...(await w.inbox())].sort()).eql(['conversation', 'warden']);
    w.stop();
  });

  it('should leave the Warden’s item, and no gap, when Asks cannot be read', async () => {
    // Arrange
    const w = world();
    w.state.unreadable = true;

    // Act
    await w.look(4);

    // Assert
    w.state.unreadable = false;
    should(await w.inbox()).eql(['warden']);
    w.stop();
  });

  it('should close the Warden’s item once Conversation’s ask for the dialog appears', async () => {
    // Arrange
    const w = world();
    await w.look(3);
    const before = await w.inbox();

    // Act
    await w.conversationAsks(PLAN.id);
    await w.look(2);

    // Assert
    should(before).eql(['warden']);
    should(await w.inbox()).eql(['conversation']);
    w.stop();
  });

  it('should close the notice an earlier run left for an older dialog, with nothing remembered, and keep this dialog’s one', async () => {
    // Arrange
    const w = world();
    await w.olderNotice();

    // Act
    await w.look(4);

    // Assert
    should(await w.inbox()).eql(['warden']);
    w.stop();
  });

  it('should close the notice an earlier run left when no dialog stands anywhere now', async () => {
    // Arrange
    const w = world({ screen: false });
    await w.olderNotice();

    // Act
    await w.look(4);

    // Assert
    should(await w.inbox()).eql([]);
    w.stop();
  });
});

for (const network of NETWORKS)
  it('offline dialog notices through late.outage: ' + network, async () => {
    const w = world({ network });
    try {
      await w.look(3);
      should((await w.inbox()).length).equal(network === 'refused' ? 0 : 1);
    } finally {
      w.stop();
    }
  });
it('keeps an older dialog notice open during an outage', async () => {
  const w = world({ network: 'refused' });
  try {
    await w.olderNotice();
    await w.look(3);
    should(await w.inbox()).eql(['warden']);
  } finally {
    w.stop();
  }
});
