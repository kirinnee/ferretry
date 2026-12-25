import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { findAll } from '../../daemon/ask-reads.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * With nothing of warden.yaml in effect (the file does not check and no kept copy does either) the Warden answers NO prompt and
 * clears no screen, exactly as when it is switched off, through the REAL Warden registration: a ferret sits on a menu no rule
 * knows. A readable file has the Warden raise its one item for the wait; a switched-off Warden and an unreadable file raise none, and a
 * first file that only WAITS for the owner's yes changes nothing (the defaults go on).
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

type Standing = 'readable' | 'off' | 'unreadable' | 'waiting';

/** The kernel's own answer for the file: in effect, or not at all (the file does not check, or waits for a yes). */
function configFor(standing: Standing) {
  const port = wardenConfig(
    standing === 'off' ? { enabled: false } : standing === 'readable' ? { enabled: true } : undefined,
  );
  if (standing === 'unreadable' || standing === 'waiting')
    return Object.assign(port, {
      fileState: () => ({ state: standing === 'unreadable' ? 'invalid' : 'held', inEffect: false, sentences: ['x'] }),
    });
  return port;
}

function world(standing: Standing) {
  const fake = fakeKernel({ config: configFor(standing), start: '2026-12-25T18:00:00.000Z' });
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), mode: 'interactive', state: 'idle' });
  ferrets.setPrompt(ferretId('f1'), { dialog: PLAN } as never);
  const rig = wardenAsks();
  const disarm = createWardenSubsystem({
    kernel: fake.kernel,
    accounts: () => ({ ownerHold: () => false }) as never,
    ferrets,
    conversation: fakeConversation(),
    asks: rig.asks,
    usage: () => undefined,
    board: () => undefined,
    runtimes: () => fakeRuntimes(),
    terminals: () => fakeTerminals([]),
    monotonicMs: () => fake.kernel.clock.nowMs(),
  }).arm();
  return {
    look: async (looks = 4): Promise<void> => {
      for (let at = 0; at < looks; at += 1) {
        await fake.clock.advance(DIALOG_TICK);
        for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
    },
    inbox: async (): Promise<readonly string[]> =>
      (await findAll(rig.asks, { in: 'ferret:f1', state: ['open'] })).map(ask => ask.raiser ?? '?'),
    stop: () => (disarm as undefined | (() => void))?.(),
  };
}

describe('the Warden answers no prompt while nothing of warden.yaml is in effect', () => {
  it('should raise its item for a ferret waiting on a menu when the file reads', async () => {
    const w = world('readable');

    await w.look();

    should(await w.inbox()).eql(['warden']);
    w.stop();
  });

  it("should go on as with the defaults when a first file only waits for the owner's yes", async () => {
    const w = world('waiting');

    await w.look();

    should(await w.inbox()).eql(['warden']);
    w.stop();
  });

  it.each(['off', 'unreadable'] as const)(
    'should look at no screen at all, as when it is switched off (%s)',
    async standing => {
      const w = world(standing);

      await w.look();

      should(await w.inbox()).eql([]);
      w.stop();
    },
  );
});
