import { describe, it } from 'bun:test';
import should from 'should';
import { ORIGIN } from '../../../support/daemon/passkey-authenticator.ts';
import { fixture, OTHER_ORIGIN, remote } from '../../../support/daemon/step-up-fixture.ts';
import { acceptedHostedAppOrigins } from '@ferretry/kernel/contract';

/**
 * A build may ACCEPT two addresses for one app (owner decision, 2026-12-23). The service asks the host's list, so these tests inject
 * the list the host would hand it with a second address built in: the second address is served, a third is refused, (a passkey made at one address does not answer at the other: step-up/service.test.ts, "a confirmation no passkey at this origin could give").
 */
const THIRD = 'https://third.example.test';
const accepted = acceptedHostedAppOrigins(ORIGIN, [OTHER_ORIGIN]);

describe('StepUpService with two accepted addresses', () => {
  it('should serve options at the second address and refuse them at a third, at each place that asks the list', async () => {
    // Arrange
    const { service } = fixture({ origins: accepted, settings: { unlockOnOpen: true } });

    // Act / Assert — the second address is not refused as "not served" (a device with no passkey is told so instead)
    should(await service.registrationOptions(remote(), OTHER_ORIGIN)).not.eql({
      ok: false,
      refusal: 'origin-not-allowed',
    });
    should(await service.stepUpOptions(remote(), OTHER_ORIGIN)).not.eql({ ok: false, refusal: 'origin-not-allowed' });
    should(await service.unlockOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'no-passkey' });
    // A third address is refused at every one of them.
    should(await service.registrationOptions(remote(), THIRD)).eql({ ok: false, refusal: 'origin-not-allowed' });
    should(await service.stepUpOptions(remote(), THIRD)).eql({ ok: false, refusal: 'origin-not-allowed' });
    should(await service.unlockOptions(remote(), THIRD)).eql({ ok: false, refusal: 'origin-not-allowed' });
  });

  it('should refuse the second address when the host hands over the main address alone', async () => {
    // Arrange — what a place that knows only the main address would do
    const { service } = fixture({ origins: [ORIGIN], settings: { unlockOnOpen: true } });

    // Act / Assert
    should(await service.unlockOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'origin-not-allowed' });
  });
});
