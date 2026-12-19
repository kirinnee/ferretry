import { describe, it } from 'bun:test';
import should from 'should';
import { STEP_UP_ACTS } from '../../../../daemon/lib/wire.ts';
import { fixture, passkeyStepUp, phone } from '../../../support/daemon/step-up-fixture.ts';

/**
 * ONE PASSKEY PROOF BUYS ONE ACT, over the REAL step-up service, registry and WebAuthn verifier: no fake claim stands in
 * for the registry. A proof the person gave for a named act (`register-worker`, `add-device`) is taken only by a claim
 * that names that act, exactly once; a claim naming no act takes only a proof that was given for none.
 */

/** A phone with a registered passkey and no step-up held, and a function that proves the passkey for an act. */
async function enrolled() {
  const access = fixture();
  const prove = await passkeyStepUp(access);
  access.registry.forgetDevice(phone.deviceId);
  return { service: access.service, prove };
}

describe('step-up proofs are isolated by act', () => {
  it('should refuse an act-less claim of a register-worker proof and leave it for the register-worker claim', async () => {
    // Arrange
    const { service, prove } = await enrolled();
    await prove(STEP_UP_ACTS.registerWorker);

    // Act
    const actless = service.claimFresh(phone);
    const asDevice = service.claimFresh(phone, STEP_UP_ACTS.addDevice);
    const asWorker = service.claimFresh(phone, STEP_UP_ACTS.registerWorker);
    const again = service.claimFresh(phone, STEP_UP_ACTS.registerWorker);

    // Assert
    should(actless).be.false();
    should(asDevice).be.false();
    should(asWorker).be.true();
    should(again).be.false();
  });

  it('should refuse an add-device proof to a worker claim and to an act-less claim, and spend it once', async () => {
    // Arrange
    const { service, prove } = await enrolled();
    await prove(STEP_UP_ACTS.addDevice);

    // Act
    const asWorker = service.claimFresh(phone, STEP_UP_ACTS.registerWorker);
    const actless = service.claimFresh(phone);
    const asDevice = service.claimFresh(phone, STEP_UP_ACTS.addDevice);
    const again = service.claimFresh(phone, STEP_UP_ACTS.addDevice);

    // Assert
    should(asWorker).be.false();
    should(actless).be.false();
    should(asDevice).be.true();
    should(again).be.false();
  });

  it('should still let an act-less claim take a proof given for no act, once', async () => {
    // Arrange
    const { service, prove } = await enrolled();
    await prove(undefined as never);

    // Act
    const asDevice = service.claimFresh(phone, STEP_UP_ACTS.addDevice);
    const actless = service.claimFresh(phone);
    const again = service.claimFresh(phone);

    // Assert
    should(asDevice).be.false();
    should(actless).be.true();
    should(again).be.false();
  });
});
