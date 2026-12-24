import { describe, it } from 'bun:test';
import type { AskId } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { signInApprovalRefOfKey } from '../../../contract/index.ts';
import { SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';
import { TwoFactorSeedAgendaAdapter } from './lib.ts';

const STAGE = `st_${'a'.repeat(24)}` as const;

/** The confirm-in-app card (docs/secrets.md, "2FA keys"): it saves nothing by itself. */
describe('a staged 2FA seed card on the owner’s asks', () => {
  it('S101 should carry the stage alone, under its own key, raise once, and close', async () => {
    // Arrange
    const store = new StubAsksV2Store();
    const adapter = new TwoFactorSeedAgendaAdapter(new SignInApprovalAsks(store.view('accounts')));

    // Act
    const id = await adapter.raise('s1', {
      stage: STAGE,
      subject: 'Save automatic codes to an account?',
      why: 'Save automatic codes to your account on github.com? Deny it if you did not ask.',
      context: '- Password and code both come from this machine then.',
      expiresAt: '2026-10-31T12:02:00.000Z',
    });
    const again = await adapter.raise('s1', {
      stage: STAGE,
      subject: 'Save automatic codes to an account?',
      why: 'Asked again.',
      context: '-',
      expiresAt: '2026-10-31T12:02:00.000Z',
    });
    await adapter.close('s1', id, 'Saved');

    // Assert
    const held = store.asks.get(id);
    // The stage alone (secrev-1329a M2): an account's handle is often its label and username, and any ferret or
    // device reading the asks would read it.
    should(held?.full.raiseKey).equal(`accounts.two-factor-seed:${STAGE}`);
    should(signInApprovalRefOfKey(held?.full.raiseKey)).eql({ kind: 'two-factor-seed', stage: STAGE });
    should(JSON.stringify(held?.full)).not.containEql('GITHUB');
    should(held?.full).match({ type: 'permission', raisedBy: 'daemon', from: 's1', state: 'dismissed' });
    should(again).equal(id);
    should(store.asks.size).equal(1);
  });

  it('should close nothing for an id that is not an ask', async () => {
    const store = new StubAsksV2Store();
    await new TwoFactorSeedAgendaAdapter(new SignInApprovalAsks(store.view('accounts'))).close(
      's1',
      'not-an-ask' as AskId,
      'Saved',
    );
    should(store.asks.size).equal(0);
  });

  it('should throw the sentence Asks gave when the card cannot be raised', async () => {
    const adapter = new TwoFactorSeedAgendaAdapter(
      new SignInApprovalAsks({
        raise: async () => Promise.reject(new Error('Asks is paused')),
        find: async () => ({ rows: [] }) as never,
        show: async () => undefined,
        close: async () => undefined,
      }),
    );
    await adapter
      .raise('s1', { stage: STAGE, subject: 's', why: 'w', context: 'c', expiresAt: '2026-10-31T12:02:00.000Z' })
      .then(
        () => should.fail(undefined, undefined, 'it raised'),
        (error: Error) => should(error.message).equal('Asks is paused'),
      );
  });
});
