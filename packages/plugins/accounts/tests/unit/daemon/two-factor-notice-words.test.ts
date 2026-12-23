import { describe, expect, it } from 'bun:test';
import { checkNoticeWords, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { padInputValue } from '../../../contract/routes/index.ts';
import { SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { TwoFactorSeedAgendaAdapter } from '../../../daemon/lib/two-factor-agenda.ts';
import { TwoFactorSeedStages } from '../../../daemon/lib/two-factor-seeds.ts';
import { CLOCK, CountingSealed, daemonOver, FakeSecretCipher, MemoryLoginIndex, SEED } from './support.ts';

/**
 * THE WORDS OF THE CONFIRM-IN-APP CARD (`two-factor-seeds.ts`, raised by `two-factor-agenda.ts`), with the worst input: an account
 * named with thirty words, a sign-in place as long as a name can be, and a ferret named with forty words who asked.
 */

const LONG_NAME = 'a-very-long-callsign-that-keeps-going-and-going-for-a-whole-line';
const LONG_HOST = `${'a'.repeat(60)}.${'b'.repeat(60)}.example.com`;

describe('the card that asks the owner to save automatic codes', () => {
  it('should be understandable for the longest account, place and asking ferret', async () => {
    const daemon = daemonOver(new MemoryLoginIndex(), new CountingSealed());
    const label = Array.from({ length: 11 }, (_, index) => `account${String(index)}`).join(' ');
    await daemon.directory.putAccount('SITE', { label });
    await daemon.directory.addSignIn('SITE', { place: { kind: 'site', domains: [LONG_HOST], match: [LONG_HOST] } });
    const store = new StubAsksV2Store();
    const stages = new TwoFactorSeedStages({
      accounts: daemon.directory,
      cipher: new FakeSecretCipher(),
      clock: { nowMs: () => Date.parse(CLOCK.now()) },
      anyPasskey: async () => true,
      hostName: 'a-host-with-a-fairly-long-name.local',
      agenda: new TwoFactorSeedAgendaAdapter(new SignInApprovalAsks(store.view('accounts'))),
      ownerSession: async () => 's1',
    } as never);
    const caller = { key: 'host-one', device: false };
    const staged = await stages.stage('SITE', { padded: padInputValue(SEED), totpAcknowledged: true as const }, caller);
    await stages.confirmInApp('SITE', staged.stage, undefined, LONG_NAME, caller);
    const held = [...store.asks.values()][0]?.full;
    expect(held).toBeDefined();
    checkNoticeWords({
      title: held?.title ?? '',
      why: held?.why ?? '',
      context: held?.context,
      howToResolve: held?.howToResolve,
    });
  });
});
