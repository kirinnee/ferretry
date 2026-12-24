import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { daemonNotices, wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * The clean-up of old notices through the real subsystem: an older build's card of a ferret that waits for a login closes only on a
 * fact that was read. Ferrets answers a screen it could not read with `{ unreadable: true }`, and that is no fact about a limit.
 */

const TITLE = 'Nora could not be moved: its login hit its limit';

describe('the clean-up of old notices on a ferret whose screen cannot be read', () => {
  it('should keep the card while the screen is unreadable, and close it once the screen is read and shows no limit', async () => {
    const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-22T08:00:00.000Z' });
    const ferrets = new FakeFerrets();
    Object.assign(ferrets, { rosterComplete: async () => true });
    ferrets.add({ id: ferretId('nora'), name: 'Nora', mode: 'interactive', state: 'idle' });
    let readable = false;
    Object.assign(ferrets, { prompt: async () => (readable ? { turnState: 'your-turn' } : { unreadable: true }) });
    const { asks } = wardenAsks();
    await new AsksWardenAgenda(asks, new NoticeEntries()).notice('nora', {
      sourceRef: 'warden-auto-move',
      subject: TITLE,
      why: 'Nothing to do.',
      howToResolve: 'Nothing to answer.',
      context: '',
    });
    const subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      accounts: () => ({ ownerHold: () => false }) as never,
      ferrets,
      conversation: fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never }),
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    const disarm = subsystem.arm();
    const pass = async (minutes: number): Promise<readonly string[]> => {
      for (let half = 0; half < minutes * 2; half += 1) {
        await fake.clock.advance(30_000);
        for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
      }
      return (await daemonNotices(asks)).map(notice => notice.title);
    };
    try {
      should(await pass(11)).containEql(TITLE);
      readable = true;
      should(await pass(11)).not.containEql(TITLE);
    } finally {
      disarm();
    }
  });
});
