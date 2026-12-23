import { describe, it } from 'bun:test';
import {
  MAX_PASSKEYS_PER_DEVICE,
  PASSKEY_CHALLENGE_TTL_SECONDS,
  PASSKEY_REGISTRATION_WINDOW_SECONDS,
  type SecuritySettings,
  STEP_UP_ACTS,
  STEP_UP_TTL_SECONDS,
} from '../../../../daemon/lib/wire.ts';
import { toBase64Url } from '../../../../daemon/lib/proof/binary.ts';
import should from 'should';
import {
  type DeviceKeyRotationPort,
  type PasskeysChange,
  PasskeysChangedSignal,
  passkeyAddedNotice,
  relyingPartyIdFor,
  type StepUpCaller,
  type StepUpService,
  type StoredPasskey,
  type UnlockLedgerPort,
} from '../../../../daemon/lib/step-up/index.ts';
import {
  type Authenticator,
  assertion,
  attestedCredential,
  CHALLENGE,
  CREDENTIAL_ID,
  cbor,
  clientData,
  es256Authenticator,
  ORIGIN,
  registration,
} from '../../../support/daemon/passkey-authenticator.ts';
import { deviceId } from '../push/support.ts';
import {
  after,
  CONFIRM,
  fixture,
  laptop,
  OTHER_ORIGIN,
  PAIRED_AT_MS,
  phone,
  remote,
} from '../../../support/daemon/step-up-fixture.ts';

/**
 * The step-up service over the REAL WebAuthn verifier and a software authenticator, so every verdict
 * here is a verdict on bytes laid out as an authenticator lays them out — origin binding and the
 * counter rule included — rather than on a fake's say-so.
 */

const registrationBody = async (authenticator: Authenticator, credentialId = CREDENTIAL_ID) => {
  const made = await registration(authenticator, {
    auth: { flags: 0x45, attested: attestedCredential(cbor(authenticator.coseKey), credentialId) },
  });
  return {
    credentialId: toBase64Url(credentialId),
    clientDataJSON: toBase64Url(made.clientDataJSON),
    attestationObject: toBase64Url(made.attestationObject),
  };
};

const assertionBody = async (
  authenticator: Authenticator,
  overrides: Parameters<typeof assertion>[1] = {},
  credentialId = toBase64Url(CREDENTIAL_ID),
) => {
  const made = await assertion(authenticator, overrides);
  return {
    credentialId,
    clientDataJSON: toBase64Url(made.clientDataJSON),
    authenticatorData: toBase64Url(made.authenticatorData),
    signature: toBase64Url(made.signature),
  };
};

/** An assertion over `challenge` by `authenticator`, as the existing passkey's answer to `confirm`. */
const confirmationBy = async (
  authenticator: Authenticator,
  challenge: Uint8Array = CONFIRM,
  signCount = 1,
  credentialId = toBase64Url(CREDENTIAL_ID),
) =>
  await assertionBody(
    authenticator,
    { client: clientData('webauthn.get', { challenge: toBase64Url(challenge) }), auth: { signCount } },
    credentialId,
  );

const SECOND_ID = Uint8Array.from({ length: 16 }, () => 0x11);

/** Registers the phone's first passkey through both calls, as the app does. */
async function enrol(service: StepUpService, authenticator: Authenticator, caller = remote()) {
  const options = await service.registrationOptions(caller, ORIGIN);
  should(options.ok).be.true();
  return await service.register(caller, await registrationBody(authenticator));
}

describe('StepUpService', () => {
  it('S-2 stamps the real passkey challenge with exactly one staged login id, claimed once', async () => {
    const { service } = fixture();
    const authenticator = await es256Authenticator();
    should((await enrol(service, authenticator)).ok).be.true();
    const options = await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.loosenConfig, 'staged-a');
    should(options.ok).be.true();
    const signed = await assertionBody(authenticator);
    should((await service.stepUp(remote(), signed)).ok).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.loosenConfig, 'staged-b')).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.addDevice, 'staged-a')).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.loosenConfig)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.loosenConfig, 'staged-a')).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.loosenConfig, 'staged-a')).be.false();
    should((await service.stepUp(remote(), signed)).ok).be.false();
  });

  describe('a caller that is not a device', () => {
    it('G103 should refuse every ceremony with not-a-device', async () => {
      // Arrange
      const { service } = fixture();
      const nobody: StepUpCaller = { hostLocal: true };
      const authenticator = await es256Authenticator();

      // Act
      const outcomes = [
        await service.view(nobody),
        await service.registrationOptions(nobody, ORIGIN),
        await service.register(nobody, await registrationBody(authenticator)),
        await service.stepUpOptions(nobody, ORIGIN),
        await service.stepUp(nobody, await assertionBody(authenticator)),
      ];

      // Assert
      should(outcomes).eql(outcomes.map(() => ({ ok: false, refusal: 'not-a-device' })));
    });

    it('should refuse registration options for a device the directory no longer knows', async () => {
      // Arrange — a window the owner re-opened, still in memory, for a device whose grant is already gone
      const { service, directory } = fixture({ nowMs: PAIRED_AT_MS + 86_400_000 });
      await service.reopenRegistration({ hostLocal: true }, phone.deviceId);
      directory.paired = false;

      // Act
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      should(options).eql({ ok: false, refusal: 'not-a-device' });
    });
  });

  describe('who may register a passkey (B2)', () => {
    it('should open the first-passkey window for ten minutes after pairing', async () => {
      // Arrange
      const { service } = fixture();

      // Act
      const view = await service.view(remote());

      // Assert
      should(view).eql({
        ok: true,
        value: {
          passkeys: [],
          deviceName: 'Phone',
          registration: 'first-window',
          registrationClosesAt: new Date(PAIRED_AT_MS + PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000).toISOString(),
        },
      });
    });

    it('should say the one app address it takes a passkey for, the very one its check uses, and none when there are more', async () => {
      // Arrange
      const one = fixture({ origins: [ORIGIN] }).service;
      const two = fixture({ origins: [ORIGIN, OTHER_ORIGIN] }).service;

      // Act
      const said = await one.view(remote());
      const unsaid = await two.view(remote());

      // Assert
      should(said.ok && said.value.appOrigin).equal(ORIGIN);
      should((await one.registrationOptions(remote(), ORIGIN)).ok).be.true();
      should(await one.registrationOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'origin-not-allowed' });
      should(unsaid.ok && 'appOrigin' in unsaid.value).be.false();
    });

    it('should close the window once it lapses', async () => {
      // Arrange
      const { service } = fixture({ nowMs: PAIRED_AT_MS + PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000 });

      // Act
      const view = await service.view(remote());
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      should(view).eql({ ok: true, value: { passkeys: [], deviceName: 'Phone', registration: 'closed' } });
      should(options).eql({ ok: false, refusal: 'registration-closed' });
    });

    it('should close the window for a device the directory no longer knows', async () => {
      // Arrange
      const { service } = fixture({ paired: false });

      // Act / Assert
      should(await service.view(remote())).eql({ ok: true, value: { passkeys: [], registration: 'closed' } });
    });

    it('should ask a device that holds a passkey to confirm with it, and let a step-up stand in for nothing', async () => {
      // Arrange — enrolled inside the window, then stepped up: it holds a live step-up now.
      const { service } = fixture({ challenges: [CHALLENGE, CHALLENGE, CHALLENGE, CONFIRM] });
      const first = await es256Authenticator();
      await enrol(service, first);
      await service.stepUpOptions(remote(), ORIGIN);
      should((await service.stepUp(remote(), await assertionBody(first))).ok).be.true();

      // Act
      const view = await service.view(remote());
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      should(service.held(phone)).be.true();
      should(view).match({ ok: true, value: { registration: 'confirm-existing' } });
      should(options).match({
        ok: true,
        value: {
          challenge: toBase64Url(CHALLENGE),
          confirm: {
            challenge: toBase64Url(CONFIRM),
            rpId: relyingPartyIdFor(ORIGIN),
            allowCredentials: [{ type: 'public-key', id: toBase64Url(CREDENTIAL_ID) }],
            timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1_000,
          },
        },
      });
    });

    it('should add a second passkey only with a fresh assertion by the first, made for this registration', async () => {
      // Arrange — long after the window, holding no step-up.
      const { clock, service, store, audited } = fixture({ challenges: [CHALLENGE, CHALLENGE, CONFIRM] });
      const first = await es256Authenticator();
      await enrol(service, first);
      clock.now += STEP_UP_TTL_SECONDS * 1_000;
      const second = await es256Authenticator();

      // Act
      await service.registrationOptions(remote(), ORIGIN);
      const added = await service.register(remote(), {
        ...(await registrationBody(second, SECOND_ID)),
        confirmation: await confirmationBy(first),
      });

      // Assert — added, the first passkey's counter moved, and no step-up was granted by any of it.
      should(added).match({ ok: true, value: { id: toBase64Url(SECOND_ID), origin: ORIGIN } });
      should(store.rows.map(row => [row.credentialId, row.signCount])).eql([
        [toBase64Url(CREDENTIAL_ID), 1],
        [toBase64Url(SECOND_ID), 0],
      ]);
      should(service.held(phone)).be.false();
      should(audited.map(entry => entry.changes)).eql([
        [`passkey.added=${phone.deviceId}`],
        [`passkey.added=${phone.deviceId}`],
      ]);
    });

    it('should refuse a second passkey with a missing, stale, wrong-purpose or other-device confirmation', async () => {
      // Arrange — each attempt asks for fresh options; the daemon issues R, C each time (and S for a step-up).
      const STALE = Uint8Array.from({ length: 32 }, () => 0x42);
      const STEP = Uint8Array.from({ length: 32 }, () => 0x24);
      const { service, store, registry } = fixture({
        challenges: [CHALLENGE, CHALLENGE, STALE, CHALLENGE, CONFIRM, STEP, CHALLENGE, CONFIRM, CHALLENGE, CONFIRM],
      });
      const first = await es256Authenticator();
      await enrol(service, first);
      registry.open(laptop);
      const laptopKey = await es256Authenticator();
      const laptopId = toBase64Url(new Uint8Array([9, 9, 9, 9]));
      store.rows.push({ ...(store.rows[0] as StoredPasskey), credentialId: laptopId, deviceId: laptop.deviceId });
      const second = await registrationBody(await es256Authenticator(), SECOND_ID);

      // Act
      // 1. No confirmation at all — holding a session (or a step-up) is not one.
      await service.registrationOptions(remote(), ORIGIN); // R, STALE
      const missing = await service.register(remote(), second);
      // 2. Stale: answers the confirm challenge from an EARLIER options call.
      await service.registrationOptions(remote(), ORIGIN); // R, C
      const stale = await service.register(remote(), { ...second, confirmation: await confirmationBy(first, STALE) });
      // 3. Wrong purpose: a step-up's assertion offered as the confirmation.
      await service.stepUpOptions(remote(), ORIGIN); // STEP
      await service.registrationOptions(remote(), ORIGIN); // R, C
      const wrongPurpose = await service.register(remote(), {
        ...second,
        confirmation: await confirmationBy(first, STEP),
      });
      // 4. Another device's passkey, signing a perfectly fresh confirm challenge.
      await service.registrationOptions(remote(), ORIGIN); // R, C
      const otherDevice = await service.register(remote(), {
        ...second,
        confirmation: await confirmationBy(laptopKey, CONFIRM, 1, laptopId),
      });

      // Assert
      for (const outcome of [missing, stale, wrongPurpose, otherDevice])
        should(outcome).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows.filter(row => row.deviceId === phone.deviceId)).have.length(1);
    });

    it('should not let page code add a software passkey to a device that holds one, step-up or not', async () => {
      // Page code (XSS, a malicious deploy) can mint a key pair with WebCrypto and build a registration
      // and an "assertion" with it, flags and all. It cannot sign with the passkey the daemon holds.
      // Arrange
      const { service, store, registry } = fixture({ challenges: [CHALLENGE, CHALLENGE, CONFIRM] });
      await enrol(service, await es256Authenticator());
      registry.grant(phone, PAIRED_AT_MS + 60_000);
      const forged = await es256Authenticator();

      // Act
      await service.registrationOptions(remote(), ORIGIN);
      const selfSigned = await service.register(remote(), {
        ...(await registrationBody(forged, SECOND_ID)),
        confirmation: await confirmationBy(forged, CONFIRM, 1, toBase64Url(SECOND_ID)),
      });
      await service.registrationOptions(remote(), ORIGIN);
      // The forged key claiming the REAL credential's id: the signature does not verify under its key.
      const impersonated = await service.register(remote(), {
        ...(await registrationBody(forged, SECOND_ID)),
        confirmation: await confirmationBy(forged),
      });

      // Assert
      should(selfSigned).eql({ ok: false, refusal: 'not-verified' });
      should(impersonated).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows).have.length(1);
    });

    it('should refuse options for a confirmation no passkey at this origin could give', async () => {
      // Arrange — the phone's only passkey was made at ORIGIN.
      const { service } = fixture();
      await enrol(service, await es256Authenticator());

      // Act / Assert
      should(await service.registrationOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'no-passkey' });
    });

    it('should tell the other devices a passkey was added, and keep it when the notice cannot be sent', async () => {
      // Arrange
      const announced = fixture();
      const failing = fixture({ announce: async () => Promise.reject(new Error('push service down')) });

      // Act
      const told = await enrol(announced.service, await es256Authenticator());
      const kept = await enrol(failing.service, await es256Authenticator());

      // Assert
      should(told.ok && kept.ok).be.true();
      should(announced.announced).have.length(1);
      should(announced.announced[0]).eql(
        passkeyAddedNotice('Phone', phone.deviceId, announced.store.rows[0]?.createdAt ?? ''),
      );
      should(failing.store.rows).have.length(1);
    });

    it('should name each passkey addition by its own event key while every one shares the notice tag (S6)', () => {
      // Arrange
      const first = passkeyAddedNotice('Laptop', phone.deviceId, '2026-11-15T10:00:00.000Z');
      const second = passkeyAddedNotice('New phone', phone.deviceId, '2026-11-15T10:05:00.000Z');
      const again = passkeyAddedNotice('Laptop', phone.deviceId, '2026-11-15T10:00:00.000Z');

      // Act / Assert — the worker skips a re-delivery by key, so a distinct addition must not share one
      should(second.tag).equal(first.tag);
      should(second.eventKey).not.equal(first.eventKey);
      should(first.eventKey).not.equal(first.tag);
      should(again.eventKey).equal(first.eventKey);
    });

    it('should let the owner at the machine re-open a window for one passkey, ten minutes, audited', async () => {
      // Arrange — paired a day ago, so the first window is long closed; a browser is never the owner (B4)
      const { clock, service, audited } = fixture({ nowMs: PAIRED_AT_MS + 86_400_000 });
      const owner: StepUpCaller = { hostLocal: true, actor: 'admin-cli' };
      const opensAt = clock.now;

      // Act
      const byBrowser = await service.reopenRegistration(remote(), phone.deviceId);
      const byOwner = await service.reopenRegistration(owner, phone.deviceId);
      const unknown = await service.reopenRegistration(owner, deviceId('z'));
      const view = await service.view(remote());
      const added = await enrol(service, await es256Authenticator());
      // Spent by that one passkey: from now on a further one needs a confirmation by it.
      const afterwards = await service.view(remote({ ...phone, appSession: 'tab-two' }));

      // Assert
      const closesAt = new Date(opensAt + PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000).toISOString();
      should(byBrowser).eql({ ok: false, refusal: 'not-at-machine' });
      should(byOwner).eql({ ok: true, value: { deviceId: phone.deviceId, deviceName: 'Phone', closesAt } });
      should(unknown).eql({ ok: false, refusal: 'unknown-device' });
      should(view).eql({
        ok: true,
        value: { passkeys: [], deviceName: 'Phone', registration: 'reopened', registrationClosesAt: closesAt },
      });
      should(added.ok).be.true();
      should(afterwards.ok && afterwards.value.registration).equal('confirm-existing');
      should(audited).eql([
        {
          actor: 'admin-cli',
          changes: [`passkey.registration-window=${phone.deviceId}`],
          at: new Date(opensAt).toISOString(),
        },
        {
          actor: `device:${phone.deviceId}`,
          changes: [`passkey.added=${phone.deviceId}`],
          at: new Date(opensAt).toISOString(),
        },
      ]);
    });

    it('G102 should let a re-opened window add a passkey with no confirmation, for a device whose authenticator is lost', async () => {
      // Arrange — the phone holds a passkey it can no longer use; the owner re-opens its window.
      const { service, store } = fixture({ nowMs: PAIRED_AT_MS + 86_400_000 });
      store.rows.push({
        credentialId: toBase64Url(CREDENTIAL_ID),
        deviceId: phone.deviceId,
        algorithm: -7,
        publicKeySpki: 'AAAA',
        signCount: 3,
        origin: ORIGIN,
        createdAt: new Date(PAIRED_AT_MS).toISOString(),
      });
      await service.reopenRegistration({ hostLocal: true }, phone.deviceId);

      // Act
      const view = await service.view(remote());
      const options = await service.registrationOptions(remote(), ORIGIN);
      const added = await service.register(remote(), await registrationBody(await es256Authenticator(), SECOND_ID));

      // Assert
      should(view.ok && view.value.registration).equal('reopened');
      should(options.ok && 'confirm' in options.value).be.false();
      should(added.ok).be.true();
      should(service.held(phone)).be.false();
    });

    it('should close a re-opened window when its ten minutes end, or when the device is revoked', async () => {
      // Arrange
      const { clock, service } = fixture({ nowMs: PAIRED_AT_MS + 86_400_000 });
      const owner: StepUpCaller = { hostLocal: true };
      await service.reopenRegistration(owner, phone.deviceId);

      // Act
      clock.now += PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000;
      const lapsed = await service.view(remote());
      await service.reopenRegistration(owner, phone.deviceId);
      await service.forgetDevice(phone.deviceId);
      const revoked = await service.view(remote());

      // Assert
      should(lapsed.ok && lapsed.value.registration).equal('closed');
      should(revoked.ok && revoked.value.registration).equal('closed');
    });

    it('should re-check the window at registration, not trust the options call', async () => {
      // Arrange
      const { clock, service } = fixture({ nowMs: PAIRED_AT_MS + PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000 - 1 });
      await service.registrationOptions(remote(), ORIGIN);
      clock.now += 1;

      // Act
      const added = await service.register(remote(), await registrationBody(await es256Authenticator()));

      // Assert
      should(added).eql({ ok: false, refusal: 'registration-closed' });
    });

    it('should refuse past the per-device limit at options and at registration', async () => {
      // Arrange
      const { service, store } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      const template = store.rows[0] as StoredPasskey;
      for (let index = 1; index < MAX_PASSKEYS_PER_DEVICE; index += 1)
        store.rows.push({ ...template, credentialId: `c${index}` });

      // Act
      const options = await service.registrationOptions(remote(), ORIGIN);
      const added = await service.register(remote(), await registrationBody(authenticator));

      // Assert
      should(options).eql({ ok: false, refusal: 'too-many-passkeys' });
      should(added).eql({ ok: false, refusal: 'too-many-passkeys' });
    });

    it('should issue options naming this origin as the relying party and excluding held credentials', async () => {
      // Arrange
      const { service } = fixture();

      // Act
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      should(options).eql({
        ok: true,
        value: {
          challenge: toBase64Url(CHALLENGE),
          rp: { id: relyingPartyIdFor(ORIGIN), name: 'Ferretry' },
          user: {
            id: toBase64Url(new TextEncoder().encode(phone.deviceId)),
            name: 'Phone → studio',
            displayName: 'Ferretry: Phone → studio',
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -8 },
            { type: 'public-key', alg: -257 },
          ],
          timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1_000,
          excludeCredentials: [],
        },
      });
    });

    it('should name the passkey by device and machine, shortening the device first to fit 64 bytes', async () => {
      // Arrange
      const bytes = (text: string) => new TextEncoder().encode(text).length;
      const { service } = fixture({
        deviceName: 'Kirin’s very long iPhone 17 Pro Max with a story',
        machineName: 'AMER-D22HXVF42W',
      });

      // Act
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      if (!options.ok) throw new Error(options.refusal);
      should(options.value.user.name).equal('Kirin’s very long iPhone 17 Pro Max wit… → AMER-D22HXVF42W');
      should(options.value.user.displayName).equal('Ferretry: Kirin’s very long iPhone 17 P… → AMER-D22HXVF42W');
      should(bytes(options.value.user.name)).belowOrEqual(64);
      should(bytes(options.value.user.displayName)).belowOrEqual(64);
    });

    it('should keep part of the device name when the machine name alone would fill the budget', async () => {
      // Arrange
      const { service } = fixture({ deviceName: 'iPhone 17 Pro', machineName: 'm'.repeat(100) });

      // Act
      const options = await service.registrationOptions(remote(), ORIGIN);

      // Assert
      if (!options.ok) throw new Error(options.refusal);
      should(options.value.user.name).equal(`iPhone 17… → ${'m'.repeat(44)}…`);
      should(options.value.user.displayName).equal(`Ferretry: iPhone 17… → ${'m'.repeat(34)}…`);
    });

    it('should refuse options for an origin this daemon does not serve', async () => {
      // Arrange
      const { service } = fixture({ origins: [ORIGIN] });

      // Act / Assert
      should(await service.registrationOptions(remote(), OTHER_ORIGIN)).eql({
        ok: false,
        refusal: 'origin-not-allowed',
      });
      should(await service.stepUpOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'origin-not-allowed' });
    });
  });

  describe('registering', () => {
    it('should store the verified credential and grant NO step-up for it', async () => {
      // Arrange
      const { service, store } = fixture();
      const authenticator = await es256Authenticator();

      // Act
      const added = await enrol(service, authenticator);

      // Assert
      should(added).eql({
        ok: true,
        value: {
          id: toBase64Url(CREDENTIAL_ID),
          origin: ORIGIN,
          createdAt: new Date(PAIRED_AT_MS + 60_000).toISOString(),
        },
      });
      should(store.rows).eql([
        {
          credentialId: toBase64Url(CREDENTIAL_ID),
          deviceId: phone.deviceId,
          algorithm: authenticator.algorithm,
          publicKeySpki: toBase64Url(authenticator.spki),
          signCount: 0,
          origin: ORIGIN,
          createdAt: new Date(PAIRED_AT_MS + 60_000).toISOString(),
        },
      ]);
      // A registration proves nothing about the person: the next act asks for a step-up like any other.
      should(service.held(phone)).be.false();
      should(service.held({ ...phone, appSession: 'tab-two' })).be.false();
    });

    it('should refuse an answer to no challenge, and spend a challenge on a refused answer', async () => {
      // Arrange
      const { service } = fixture();
      const body = await registrationBody(await es256Authenticator());

      // Act
      const unasked = await service.register(remote(), body);
      await service.registrationOptions(remote(), ORIGIN);
      const garbled = await service.register(remote(), { ...body, attestationObject: 'A' });
      const retried = await service.register(remote(), body);

      // Assert
      should(unasked).eql({ ok: false, refusal: 'not-verified' });
      should(garbled).eql({ ok: false, refusal: 'not-verified' });
      should(retried).eql({ ok: false, refusal: 'not-verified' });
    });

    it('should refuse a credential id that is not the one the authenticator attested', async () => {
      // Arrange
      const { service } = fixture();
      await service.registrationOptions(remote(), ORIGIN);
      const body = await registrationBody(await es256Authenticator());

      // Act
      const added = await service.register(remote(), { ...body, credentialId: toBase64Url(new Uint8Array(16)) });

      // Assert
      should(added).eql({ ok: false, refusal: 'not-verified' });
    });

    it('should refuse a credential this device already holds', async () => {
      // Arrange
      const { service, store } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);

      // Act — confirmed by that very passkey, so the duplicate is what refuses
      await service.registrationOptions(remote(), ORIGIN);
      const again = await service.register(remote(), {
        ...(await registrationBody(authenticator)),
        confirmation: await confirmationBy(authenticator, CHALLENGE),
      });

      // Assert
      should(again).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows).have.length(1);
    });

    it('should refuse a credential another device already holds, and leave that device its passkey', async () => {
      // A synced passkey, or an id a device learned: registering it here would move the phone's passkey.
      // Arrange
      const { service, store, registry } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      registry.open(laptop);

      // Act — the laptop is inside its own first window and presents the phone's credential
      await service.registrationOptions(remote(laptop), ORIGIN);
      const taken = await service.register(remote(laptop), await registrationBody(authenticator));

      // Assert
      should(taken).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows.map(row => row.deviceId)).eql([phone.deviceId]);
    });

    it('should refuse an attestation the verifier rejects, saying only not-verified', async () => {
      // Arrange
      const { service } = fixture({ origins: [OTHER_ORIGIN] });
      await service.registrationOptions(remote(), OTHER_ORIGIN);

      // Act — the attestation was made at ORIGIN, which this daemon does not serve.
      const added = await service.register(remote(), await registrationBody(await es256Authenticator()));

      // Assert
      should(added).eql({ ok: false, refusal: 'not-verified' });
    });
  });

  describe('stepping up', () => {
    it('should grant a step-up for this app session for the window, and record the counter', async () => {
      // Arrange
      const { clock, service, store, registry } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      registry.forgetDevice(phone.deviceId);

      // Act
      const options = await service.stepUpOptions(remote(), ORIGIN);
      const stepped = await service.stepUp(remote(), await assertionBody(authenticator, { auth: { signCount: 5 } }));

      // Assert
      should(options).eql({
        ok: true,
        value: {
          challenge: toBase64Url(CHALLENGE),
          rpId: relyingPartyIdFor(ORIGIN),
          allowCredentials: [{ type: 'public-key', id: toBase64Url(CREDENTIAL_ID) }],
          timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1_000,
        },
      });
      should(stepped).eql({
        ok: true,
        value: { expiresAt: new Date(clock.now + STEP_UP_TTL_SECONDS * 1_000).toISOString() },
      });
      should(store.rows[0]?.signCount).equal(5);
      should(service.held(phone)).be.true();
      should((await service.view(remote())).ok && (await service.view(remote()))).match({
        value: { stepUpUntil: new Date(clock.now + STEP_UP_TTL_SECONDS * 1_000).toISOString() },
      });
      clock.now += STEP_UP_TTL_SECONDS * 1_000;
      should(service.held(phone)).be.false();
    });

    it('G82 should stamp the proof with the act the options asked for, and claim it for that act only', async () => {
      // Arrange
      const { service, registry } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      registry.forgetDevice(phone.deviceId);

      // Act
      await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.registryInstall);
      await service.stepUp(remote(), await assertionBody(authenticator));

      // Assert
      should(service.claimFresh(phone, STEP_UP_ACTS.loosenConfig)).be.false();
      should(service.claimFresh(phone, STEP_UP_ACTS.registryInstall)).be.true();
      should(service.claimFresh(phone, STEP_UP_ACTS.registryInstall)).be.false();
    });

    it('should leave a proof asked for no act unstamped, so no named act claims it', async () => {
      // Arrange
      const { service, registry } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      registry.forgetDevice(phone.deviceId);

      // Act
      await service.stepUpOptions(remote(), ORIGIN);
      await service.stepUp(remote(), await assertionBody(authenticator));

      // Assert
      should(service.claimFresh(phone, STEP_UP_ACTS.registryInstall)).be.false();
      should(service.claimFresh(phone)).be.true();
    });

    it('should accept only a credential registered to THIS device: a synced passkey steps up nobody else', async () => {
      // iCloud Keychain or Google Password Manager puts the phone's credential on the laptop too. It is the
      // phone's: a valid signature by it, presented by another paired device, is refused.
      // Arrange
      const { service, store, registry } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      registry.open(laptop);
      // The laptop holds a passkey of its own, so it is offered a challenge at all.
      const own = toBase64Url(new Uint8Array([7, 7, 7, 7]));
      const phonesPasskey = store.rows[0];
      if (phonesPasskey === undefined) throw new Error('the phone enrolled no passkey');
      store.rows.push({ ...phonesPasskey, credentialId: own, deviceId: laptop.deviceId });

      // Act
      const options = await service.stepUpOptions(remote(laptop), ORIGIN);
      const synced = await service.stepUp(remote(laptop), await assertionBody(authenticator));

      // Assert — offered only its own credential, and the phone's is not accepted from it
      should(options.ok && options.value.allowCredentials).eql([{ type: 'public-key', id: own }]);
      should(synced).eql({ ok: false, refusal: 'not-verified' });
      should(service.held(laptop)).be.false();
      should(store.rows[0]?.signCount).equal(phonesPasskey.signCount);
    });

    it('G100 should not let a step-up held by one app session count for another of the same device', async () => {
      // Arrange
      const { service } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      const otherTab = { ...phone, appSession: 'tab-two' };

      // Act — the second tab answers the FIRST tab's challenge.
      await service.stepUpOptions(remote(), ORIGIN);
      const crossed = await service.stepUp(remote(otherTab), await assertionBody(authenticator));

      // Assert
      should(crossed).eql({ ok: false, refusal: 'not-verified' });
      should(service.held(otherTab)).be.false();
    });

    it('should answer a challenge once', async () => {
      // Arrange
      const { service } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      await service.stepUpOptions(remote(), ORIGIN);
      const body = await assertionBody(authenticator, { auth: { signCount: 1 } });

      // Act
      const first = await service.stepUp(remote(), body);
      const replay = await service.stepUp(remote(), body);

      // Assert
      should(first.ok).be.true();
      should(replay).eql({ ok: false, refusal: 'not-verified' });
    });

    it('should refuse an answer after the challenge lapsed', async () => {
      // Arrange
      const { clock, service } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      await service.stepUpOptions(remote(), ORIGIN);
      clock.now += PASSKEY_CHALLENGE_TTL_SECONDS * 1_000;

      // Act / Assert
      should(await service.stepUp(remote(), await assertionBody(authenticator))).eql({
        ok: false,
        refusal: 'not-verified',
      });
    });

    it('should refuse a rewound or stuck counter, keep the stored one and write the refusal down', async () => {
      // Arrange
      const { service, store, audited } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      await service.stepUpOptions(remote(), ORIGIN);
      await service.stepUp(remote(), await assertionBody(authenticator, { auth: { signCount: 7 } }));

      // Act
      await service.stepUpOptions(remote(), ORIGIN);
      const stuck = await service.stepUp(
        remote(),
        await assertionBody(authenticator, { auth: { signCount: 7 }, storedCount: 7 }),
      );
      await service.stepUpOptions(remote(), ORIGIN);
      const rewound = await service.stepUp(
        remote(),
        await assertionBody(authenticator, { auth: { signCount: 3 }, storedCount: 7 }),
      );

      // Assert
      should(stuck).eql({ ok: false, refusal: 'not-verified' });
      should(rewound).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows[0]?.signCount).equal(7);
      should(audited.map(entry => entry.changes).slice(1)).eql([
        [`passkey.counter-refused=${phone.deviceId}`],
        [`passkey.counter-refused=${phone.deviceId}`],
      ]);
    });

    it('should refuse a counter a concurrent assertion already moved past, and write it down', async () => {
      // Two copies of the app verify against the same stored count; the store's compare-and-set lets one win.
      // Arrange
      const { service, store, audited } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      await service.stepUpOptions(remote(), ORIGIN);
      const body = await assertionBody(authenticator, { auth: { signCount: 6 } });
      // The other tab's assertion landed first, at 9, after this one was verified against 0.
      const raced = store.updateSignCount.bind(store);
      store.updateSignCount = async (id, credentialId, count) => {
        await raced(id, credentialId, 9);
        return await raced(id, credentialId, count);
      };

      // Act
      const stepped = await service.stepUp(remote(), body);

      // Assert
      should(stepped).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows[0]?.signCount).equal(9);
      should(service.held(phone)).be.false();
      should(audited.at(-1)?.changes).eql([`passkey.counter-refused=${phone.deviceId}`]);
    });

    it('should never let a passkey registered at one origin assert for another', async () => {
      // Arrange — the phone's passkey was made at ORIGIN; both origins are served.
      const { service, store } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);

      // Act
      const options = await service.stepUpOptions(remote(), OTHER_ORIGIN);
      await service.stepUpOptions(remote(), ORIGIN);
      // An assertion whose clientData and rpIdHash name the other origin, signed by the right key.
      const relayed = await service.stepUp(
        remote(),
        await assertionBody(authenticator, {
          client: clientData('webauthn.get', { origin: OTHER_ORIGIN }),
          auth: { rpId: relyingPartyIdFor(OTHER_ORIGIN), signCount: 1 },
        }),
      );

      // Assert
      should(options).eql({ ok: false, refusal: 'no-passkey' });
      should(relayed).eql({ ok: false, refusal: 'not-verified' });
      should(store.rows[0]?.origin).equal(ORIGIN);
    });

    it('should refuse an unknown credential and undecodable fields', async () => {
      // Arrange
      const { service } = fixture();
      const authenticator = await es256Authenticator();
      await enrol(service, authenticator);
      const body = await assertionBody(authenticator);

      // Act
      await service.stepUpOptions(remote(), ORIGIN);
      const unknown = await service.stepUp(remote(), { ...body, credentialId: toBase64Url(new Uint8Array(16)) });
      await service.stepUpOptions(remote(), ORIGIN);
      const garbled = await service.stepUp(remote(), { ...body, signature: 'A' });

      // Assert
      should(unknown).eql({ ok: false, refusal: 'not-verified' });
      should(garbled).eql({ ok: false, refusal: 'not-verified' });
    });

    it('should refuse step-up options to a device with no passkey', async () => {
      // Arrange
      const { service } = fixture();

      // Act / Assert
      should(await service.stepUpOptions(remote(), ORIGIN)).eql({ ok: false, refusal: 'no-passkey' });
    });
  });

  it('should forget a revoked device’s passkeys, step-ups and challenges', async () => {
    // Arrange
    const { service, store } = fixture({ nowMs: PAIRED_AT_MS + 1 });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);

    // Act
    await service.forgetDevice(phone.deviceId);

    // Assert
    should(store.rows).eql([]);
    should(service.held(phone)).be.false();
    should(await service.stepUp(remote(), await assertionBody(authenticator))).eql({
      ok: false,
      refusal: 'not-verified',
    });
  });
});

/** The settings-driven behaviour of `docs/design/zero-trust.md` B6, over the same real verifier. */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const TRANSCRIPT = Uint8Array.from({ length: 32 }, (_, index) => index);
const NEW_KEY = 'bmV3LWtleQ';
const PROOF = 'cHJvb2Y';

/** A rotation port the case controls: what it is asked, and what it answers. */
class FakeRotation implements DeviceKeyRotationPort {
  verdict = true;
  swapped = true;
  readonly verified: Parameters<DeviceKeyRotationPort['verify']>[0][] = [];
  readonly rotated: Parameters<DeviceKeyRotationPort['rotate']>[0][] = [];

  constructor(public issuedAt: number | undefined) {}

  keyIssuedAt(): number | undefined {
    return this.issuedAt;
  }

  async verify(input: Parameters<DeviceKeyRotationPort['verify']>[0]): Promise<boolean> {
    this.verified.push(input);
    return this.verdict;
  }

  async rotate(input: Parameters<DeviceKeyRotationPort['rotate']>[0]): Promise<boolean> {
    this.rotated.push(input);
    return this.swapped;
  }
}

const inSession = (): StepUpCaller => ({ device: phone, hostLocal: false, transcriptHash: TRANSCRIPT });

describe('StepUpService step-up window (B6)', () => {
  it('should grant a step-up for the default fifteen minutes when the machine names no window', async () => {
    // Arrange
    const { clock, service } = fixture();
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);

    // Act
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator));

    // Assert
    should(stepped).eql({
      ok: true,
      value: { expiresAt: new Date(clock.now + 15 * 60_000).toISOString() },
    });
  });

  it('should grant a step-up for the window in force', async () => {
    // Arrange
    const { clock, service } = fixture({ window: { minutes: 45 } });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);

    // Act
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator));

    // Assert
    should(stepped).eql({ ok: true, value: { expiresAt: new Date(clock.now + 45 * 60_000).toISOString() } });
  });

  it('should end a step-up already held when the window is shortened', async () => {
    // Arrange
    const window = { minutes: 15 };
    const { clock, service } = fixture({ window });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);
    should((await service.stepUp(remote(), await assertionBody(authenticator))).ok).be.true();
    clock.now += 6 * 60_000;
    should(service.held(phone)).be.true();

    // Act
    window.minutes = 5;

    // Assert
    should(service.held(phone)).be.false();
  });

  it('G97 should hold a step-up for a challenge’s life only, and let one act spend it, when the window is 0', async () => {
    // Arrange
    const { clock, service } = fixture({ window: { minutes: 0 } });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);

    // Act
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator));
    const heldBefore = service.held(phone);
    service.spend(phone);

    // Assert
    should(stepped).eql({
      ok: true,
      value: { expiresAt: new Date(clock.now + PASSKEY_CHALLENGE_TTL_SECONDS * 1_000).toISOString() },
    });
    should(heldBefore).be.true();
    should(service.held(phone)).be.false();
  });

  it('should leave a step-up held when an act is spent under a window above 0', async () => {
    // Arrange
    const { service } = fixture({ window: { minutes: 15 } });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(remote(), ORIGIN);
    should((await service.stepUp(remote(), await assertionBody(authenticator))).ok).be.true();

    // Act
    service.spend(phone);

    // Assert
    should(service.held(phone)).be.true();
  });
});

describe('StepUpService unlock on opening (B6)', () => {
  /** Enrols the phone's passkey, then lets the confirmation that registering counts as lapse. */
  async function enrolled(options: Parameters<typeof fixture>[0]) {
    const world = fixture(options);
    const authenticator = await es256Authenticator();
    await enrol(world.service, authenticator);
    world.clock.now += 25 * HOUR_MS;
    return { ...world, authenticator };
  }

  const nextAssertion = (authenticator: Authenticator, signCount: number) =>
    assertionBody(authenticator, { auth: { signCount }, storedCount: signCount - 1 });

  it('should ask nobody for an unlock when the service is built without settings', async () => {
    // Arrange
    const { service } = fixture();

    // Act / Assert
    should(service.unlockRequired(phone)).be.false();
  });

  it('should ask nobody for an unlock when THIS device has its unlock off, on a machine that asks (owner ruling 2026-12-17)', async () => {
    // Arrange — a phone: the machine asks for the unlock, and this device's own setting says no.
    const { service } = await enrolled({ settings: { unlockOnOpen: true }, unlockOn: () => false });

    // Act / Assert — never confirmed, yet nothing asks, and it holds the step-up the unlock stands in for.
    should(service.unlockRequired(phone)).be.false();
    should(service.held(phone)).be.true();
    // The unlock being off never makes the fresh-proof acts easier: no per-act proof is held.
    should(service.claimFresh(phone, STEP_UP_ACTS.widenDevice)).be.false();
  });

  it('should still ask a device whose unlock is on, and one the machine says nothing of, until it confirms', async () => {
    // Arrange
    const asked = await enrolled({ settings: { unlockOnOpen: true }, unlockOn: id => id === phone.deviceId });
    const unsaid = await enrolled({ settings: { unlockOnOpen: true } });

    // Act / Assert — only the named device asks; an unwired reading asks every device (the safe default).
    should(asked.service.unlockRequired(phone)).be.true();
    should(asked.service.unlockRequired({ deviceId: deviceId('b'), appSession: 'tab-one' })).be.false();
    should(unsaid.service.unlockRequired(phone)).be.true();
  });

  it('should ask nobody when the machine-wide switch is off, whatever a device’s own setting says', async () => {
    const { service } = fixture({ settings: { unlockOnOpen: false }, unlockOn: () => true });

    should(service.unlockRequired(phone)).be.false();
  });

  it('should ask nobody for an unlock when the machine does not ask for it on opening', async () => {
    // Arrange
    const { service } = fixture({ settings: { unlockOnOpen: false } });

    // Act / Assert
    should(service.unlockRequired(phone)).be.false();
  });

  it('G81 should never count an unlock as a fresh passkey for any act', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(service.held(phone)).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.registryInstall)).be.false();
    should(service.claimFresh(phone)).be.false();
  });

  it('P37 should ask a device that has never confirmed, until it does', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    should(service.unlockRequired(phone)).be.true();
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    const granted = await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(granted.ok).be.true();
    should(service.unlockRequired(phone)).be.false();
  });

  it('should be present until the validity period lapses, and ask again at the instant it does', async () => {
    // Arrange
    const { clock, service, authenticator } = await enrolled({
      settings: { unlockOnOpen: true, unlockValidityHours: 2 },
    });
    await service.unlockOptions(remote(), ORIGIN);
    const confirmedAt = clock.now;
    await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Act / Assert
    clock.now = confirmedAt + 2 * HOUR_MS - 1;
    should(service.unlockRequired(phone)).be.false();
    clock.now = confirmedAt + 2 * HOUR_MS;
    should(service.unlockRequired(phone)).be.true();
  });

  it('should answer a confirmation with when it lapses for the device', async () => {
    // Arrange
    const { clock, service, authenticator } = await enrolled({
      settings: { unlockOnOpen: true, unlockValidityHours: 3 },
    });
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    const granted = await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(granted).eql({ ok: true, value: { unlockedUntil: new Date(clock.now + 3 * HOUR_MS).toISOString() } });
  });

  it('should answer a confirmation with the present instant when the service has no settings', async () => {
    // Arrange
    const { clock, service } = fixture();
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    const granted = await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(granted).eql({ ok: true, value: { unlockedUntil: new Date(clock.now).toISOString() } });
  });

  it('R254 should hold a confirmation for the whole device, across its app sessions', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    const otherTab = { ...phone, appSession: 'tab-two' };
    should(service.unlockRequired(otherTab)).be.true();
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(service.unlockRequired(phone)).be.false();
    should(service.unlockRequired(otherTab)).be.false();
    should(service.unlockRequired({ deviceId: deviceId('b'), appSession: 'tab-one' })).be.true();
  });

  it('G79 should make the unlock the step-up while it holds, with no per-act step-up in the registry', async () => {
    // Arrange — the unlock IS the step-up (owner decision 2026-10-14), and nothing else is held.
    const { service, authenticator, registry, clock } = await enrolled({ settings: { unlockOnOpen: true } });
    registry.forgetDevice(phone.deviceId);
    should(service.held(phone)).be.false();
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    registry.forgetDevice(phone.deviceId);

    // Assert
    should(registry.held(phone, clock.now)).be.false();
    should(service.held(phone)).be.true();
  });

  it('G80 should never count the unlock as a FRESH proof: adding a device wants a passkey for it', async () => {
    // Arrange — unlocked, `stepUpOnActions` off: every ordinary act is allowed with no prompt.
    const { service, authenticator, registry } = await enrolled({
      settings: { unlockOnOpen: true, stepUpOnActions: false },
    });
    await service.unlockOptions(remote(), ORIGIN);
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    registry.forgetDevice(phone.deviceId);

    // Act / Assert — held for ordinary acts, never fresh for one that adds access.
    should(service.held(phone)).be.true();
    should(service.freshlyHeld(phone)).be.false();

    // A passkey proved now is fresh, and one act that adds access spends it.
    await service.stepUpOptions(remote(), ORIGIN);
    should((await service.stepUp(remote(), await nextAssertion(authenticator, 2))).ok).be.true();
    should(service.freshlyHeld(phone)).be.true();
    service.spendFresh(phone);
    should(service.freshlyHeld(phone)).be.false();
    should(service.held(phone)).be.true();
  });

  it('should let an unlock-only device claim no proof, and a stepped-up one claim it exactly once', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true, stepUpOnActions: false } });
    await service.unlockOptions(remote(), ORIGIN);
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    should(service.held(phone)).be.true();

    // Act / Assert — the unlock opened the machine; it is no proof for an act.
    should(service.claimFresh(phone)).be.false();
    await service.stepUpOptions(remote(), ORIGIN);
    should((await service.stepUp(remote(), await nextAssertion(authenticator, 2))).ok).be.true();
    should([service.claimFresh(phone), service.claimFresh(phone)]).deepEqual([true, false]);
    should(service.held(phone)).be.true();
  });

  it('should stop holding the step-up at the instant the unlock lapses', async () => {
    // Arrange
    const { clock, service, authenticator, registry } = await enrolled({
      settings: { unlockOnOpen: true, unlockValidityHours: 2 },
    });
    await service.unlockOptions(remote(), ORIGIN);
    const unlockedAt = clock.now;
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    registry.forgetDevice(phone.deviceId);

    // Act / Assert
    clock.now = unlockedAt + 2 * HOUR_MS - 1;
    should(service.held(phone)).be.true();
    clock.now = unlockedAt + 2 * HOUR_MS;
    should(service.held(phone)).be.false();
  });

  it('should never spend an unlock: an act leaves the device unlocked and the step-up held', async () => {
    // Arrange
    const { service, authenticator, registry } = await enrolled({ settings: { unlockOnOpen: true } });
    await service.unlockOptions(remote(), ORIGIN);
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    registry.forgetDevice(phone.deviceId);

    // Act
    service.spend(phone);
    service.spend(phone);

    // Assert
    should(service.unlockRequired(phone)).be.false();
    should(service.held(phone)).be.true();
  });

  it('should ask a per-act step-up inside an unlock when the owner turned stepUpOnActions on', async () => {
    // Arrange
    const { service, authenticator, registry } = await enrolled({
      settings: { unlockOnOpen: true, stepUpOnActions: true },
    });
    await service.unlockOptions(remote(), ORIGIN);
    await service.unlock(remote(), await nextAssertion(authenticator, 1));
    registry.forgetDevice(phone.deviceId);

    // Act / Assert — unlocked, and still not stepped up for an act.
    should(service.unlockRequired(phone)).be.false();
    should(service.held(phone)).be.false();
  });

  it('G79 should hold the step-up with the unlock off and stepUpOnActions off: the unlock being off is not a passkey on every act (owner ruling 2026-12-17)', async () => {
    // Arrange — no unlock and no per-act switch: nothing more is asked for an ordinary act.
    const { service, registry, clock } = fixture({ settings: { unlockOnOpen: false, stepUpOnActions: false } });
    registry.grant(phone, clock.now);
    registry.forgetDevice(phone.deviceId);

    // Act / Assert
    should(service.held(phone)).be.true();
  });

  it('G79 should still ask a per-act step-up when the unlock is off and stepUpOnActions is on', async () => {
    // Arrange
    const { service, registry, clock } = fixture({ settings: { unlockOnOpen: false, stepUpOnActions: true } });
    registry.grant(phone, clock.now);
    registry.forgetDevice(phone.deviceId);

    // Act / Assert
    should(service.held(phone)).be.false();
  });

  it("should never answer a lasting act's fresh proof from the unlock being off", async () => {
    // Arrange — the step-up is held for ordinary acts, but a fresh proof is a different question.
    const { service } = fixture({ settings: { unlockOnOpen: false, stepUpOnActions: false } });

    // Act / Assert
    should(service.held(phone)).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `standup@${'a'.repeat(64)}`)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.addTwoFactorKey, 'st_0123456789abcdef01234567')).be.false();
  });

  it('should hold the unlock’s own per-act step-up after an unlock on a machine that asks per act, and spend it once at window 0', async () => {
    // Arrange — an unlock grants a per-act step-up for this app session, so the first act right after
    // unlocking is not asked again; a single-use window spends it.
    const { service, authenticator } = await enrolled({
      settings: { unlockOnOpen: true, stepUpOnActions: true, stepUpWindowMinutes: 0 },
      window: { minutes: 0 },
    });
    await service.unlockOptions(remote(), ORIGIN);
    await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Act
    const before = service.held(phone);
    service.spend(phone);

    // Assert
    should(before).be.true();
    should(service.held(phone)).be.false();
    should(service.unlockRequired(phone)).be.false();
  });

  it('should spend a single-use per-act step-up on a machine with no unlock', async () => {
    // Arrange
    const { service, registry, clock } = fixture({
      settings: { unlockOnOpen: false, stepUpOnActions: true },
      window: { minutes: 0 },
    });
    registry.grant(phone, clock.now);

    // Act
    const before = service.held(phone);
    service.spend(phone);

    // Assert
    should(before).be.true();
    should(service.held(phone)).be.false();
  });

  it('should hold the step-up as the per-act registry decides when the service has no settings', async () => {
    // Arrange
    const { service, registry, clock } = fixture();

    // Act / Assert
    should(service.held(phone)).be.false();
    registry.grant(phone, clock.now);
    should(service.held(phone)).be.true();
  });

  it('should NOT count registering a passkey as an unlock: the new device unlocks with it next', async () => {
    // Review M3: code in the page can forge an attestation, so a registration proves nothing about the person.
    // Arrange
    const { service } = fixture({ settings: { unlockOnOpen: true } });
    should(service.unlockRequired(phone)).be.true();

    // Act
    await enrol(service, await es256Authenticator());

    // Assert
    should(service.unlockRequired(phone)).be.true();
    should(service.held(phone)).be.false();
  });

  it('P38 should forget a revoked device’s confirmation', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    await service.unlockOptions(remote(), ORIGIN);
    should((await service.unlock(remote(), await nextAssertion(authenticator, 1))).ok).be.true();
    should(service.unlockRequired(phone)).be.false();

    // Act
    await service.forgetDevice(phone.deviceId);

    // Assert
    should(service.unlockRequired(phone)).be.true();
  });

  it('should refuse a confirmation that carries a rotation, and keep the device unconfirmed', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    await service.unlockOptions(remote(), ORIGIN);
    const body = await nextAssertion(authenticator, 1);

    // Act
    const refused = await service.unlock(remote(), { ...body, rotation: { deviceKey: NEW_KEY, proof: PROOF } });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
    should(service.unlockRequired(phone)).be.true();
  });

  it('should refuse a confirmation from a caller that is not a device', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });

    // Act / Assert
    should(await service.unlockOptions({ hostLocal: true }, ORIGIN)).eql({ ok: false, refusal: 'not-a-device' });
    should(await service.unlock({ hostLocal: true }, await nextAssertion(authenticator, 1))).eql({
      ok: false,
      refusal: 'not-a-device',
    });
  });

  it('should refuse unlock options for an origin the machine does not serve or a device with no passkey', async () => {
    // Arrange
    const { service } = fixture({ origins: [ORIGIN], settings: { unlockOnOpen: true } });

    // Act / Assert
    should(await service.unlockOptions(remote(), OTHER_ORIGIN)).eql({ ok: false, refusal: 'origin-not-allowed' });
    should(await service.unlockOptions(remote(), ORIGIN)).eql({ ok: false, refusal: 'no-passkey' });
  });

  it('should answer an unlock only with a challenge issued for an unlock, spending it either way', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    const body = await nextAssertion(authenticator, 1);

    // Act — a step-up challenge answers no unlock, and an unlock challenge answers once
    await service.stepUpOptions(remote(), ORIGIN);
    const crossed = await service.unlock(remote(), body);
    await service.unlockOptions(remote(), ORIGIN);
    const first = await service.unlock(remote(), body);
    const replay = await service.unlock(remote(), body);

    // Assert
    should(crossed).eql({ ok: false, refusal: 'not-verified' });
    should(first.ok).be.true();
    should(replay).eql({ ok: false, refusal: 'not-verified' });
  });

  it('should not confirm a device whose passkey answer does not check out', async () => {
    // Arrange
    const { service, authenticator } = await enrolled({ settings: { unlockOnOpen: true } });
    await service.unlockOptions(remote(), ORIGIN);
    const body = await nextAssertion(authenticator, 1);

    // Act
    const refused = await service.unlock(remote(), { ...body, signature: 'A' });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
    should(service.unlockRequired(phone)).be.true();
  });
});

/** The unlock ledger in memory, standing in for `state/unlocks.json` across a "restart". */
class MemoryUnlockLedger implements UnlockLedgerPort {
  stored = new Map<string, number>();
  writes = 0;
  failRead: Error | undefined;
  failWrite: Error | undefined;
  async read(): Promise<ReadonlyMap<string, number>> {
    if (this.failRead !== undefined) throw this.failRead;
    return new Map(this.stored);
  }
  async write(unlocks: ReadonlyMap<string, number>): Promise<void> {
    this.writes += 1;
    if (this.failWrite !== undefined) throw this.failWrite;
    this.stored = new Map(unlocks);
  }
}

describe('StepUpService unlock across a restart (owner: "we don\'t need to authenticate every time the daemon updates")', () => {
  const nextAssertion = (authenticator: Authenticator, signCount: number) =>
    assertionBody(authenticator, { auth: { signCount }, storedCount: signCount - 1 });

  /** A machine whose phone has unlocked, then a fresh copy of the service over the same ledger: a restart. */
  async function unlockedThenRestarted(settings: Partial<SecuritySettings> = { unlockOnOpen: true }) {
    const unlocks = new MemoryUnlockLedger();
    const before = fixture({ settings, unlocks });
    const authenticator = await es256Authenticator();
    await enrol(before.service, authenticator);
    before.clock.now += HOUR_MS;
    await before.service.unlockOptions(remote(), ORIGIN);
    should((await before.service.unlock(remote(), await nextAssertion(authenticator, 1))).ok).be.true();
    const unlockedAt = before.clock.now;
    const after = fixture({ settings, unlocks, nowMs: unlockedAt + HOUR_MS });
    return { unlocks, before, after, unlockedAt };
  }

  it('G75 should keep a device unlocked through a restart inside its period, and ask again once it lapses', async () => {
    // Arrange
    const { after, unlockedAt, unlocks } = await unlockedThenRestarted({ unlockOnOpen: true, unlockValidityHours: 8 });
    should(unlocks.stored.get(phone.deviceId)).equal(unlockedAt);

    // Act
    const notice = await after.service.restore();

    // Assert
    should(notice).be.undefined();
    should(after.service.unlockRequired(phone)).be.false();
    should(after.service.held(phone)).be.true();
    after.clock.now = unlockedAt + 8 * HOUR_MS;
    should(after.service.unlockRequired(phone)).be.true();
  });

  it('G78 should bring back only the unlock through a restart: a per-act step-up and a fresh proof end with the process', async () => {
    // Arrange — a machine that asks per act, so the unlock's own per-act step-up is what the device holds
    const { before, after } = await unlockedThenRestarted({ unlockOnOpen: true, stepUpOnActions: true });
    should(before.service.held(phone)).be.true();

    // Act
    await after.service.restore();

    // Assert
    should(after.service.unlockRequired(phone)).be.false();
    should(after.service.held(phone)).be.false();
    should(after.service.freshlyHeld(phone)).be.false();
  });

  it('G77 should honour a shorter period set while it was down, and the longest one a week allows', async () => {
    // Arrange
    const shorter = await unlockedThenRestarted({ unlockOnOpen: true, unlockValidityHours: 1 });
    const week = await unlockedThenRestarted({ unlockOnOpen: true, unlockValidityHours: 168 });

    // Act
    await shorter.after.service.restore();
    week.after.clock.now = week.unlockedAt + 167 * HOUR_MS;
    await week.after.service.restore();

    // Assert
    should(shorter.after.service.unlockRequired(phone)).be.true();
    should(week.after.service.unlockRequired(phone)).be.false();
  });

  it('G76 should restore nothing for a device unpaired meanwhile, an instant in the future, or one older than any period', async () => {
    // Arrange
    const unpaired = await unlockedThenRestarted();
    unpaired.after.directory.paired = false;
    const future = await unlockedThenRestarted();
    future.unlocks.stored.set(phone.deviceId, future.after.clock.now + 1);
    const ancient = await unlockedThenRestarted({ unlockOnOpen: true, unlockValidityHours: 168 });
    ancient.after.clock.now = ancient.unlockedAt + 168 * HOUR_MS;

    // Act
    await unpaired.after.service.restore();
    await future.after.service.restore();
    await ancient.after.service.restore();

    // Assert
    unpaired.after.directory.paired = true;
    should(unpaired.after.service.unlockRequired(phone)).be.true();
    should(future.after.service.unlockRequired(phone)).be.true();
    should(ancient.after.service.unlockRequired(phone)).be.true();
  });

  it('should forget a revoked device in the ledger too, so no restart brings its unlock back', async () => {
    // Arrange
    const { before, unlocks } = await unlockedThenRestarted();

    // Act
    await before.service.forgetDevice(phone.deviceId);

    // Assert
    should(unlocks.stored.has(phone.deviceId)).be.false();
  });

  it('should drop an unlock no setting could honour when it next writes', async () => {
    // Arrange
    const { before, unlocks } = await unlockedThenRestarted();
    unlocks.stored.set(laptop.deviceId, 0);
    before.clock.now += 200 * HOUR_MS;

    // Act
    await before.service.forgetDevice(laptop.deviceId);

    // Assert
    should([...unlocks.stored.keys()]).eql([]);
  });

  it('should ask every device again, and say why, when the ledger cannot be read', async () => {
    // Arrange
    const { after, unlocks } = await unlockedThenRestarted();
    unlocks.failRead = new Error('not valid JSON');

    // Act
    const notice = await after.service.restore();

    // Assert
    should(notice).equal(
      'the unlock ledger could not be read (not valid JSON), so every device is asked to unlock again',
    );
    should(after.service.unlockRequired(phone)).be.true();
    unlocks.failRead = undefined;
    // A thrown non-Error is said as itself.
    const odd = fixture({
      settings: { unlockOnOpen: true },
      unlocks: { read: async () => Promise.reject('gone'), write: async () => {} },
    });
    should(await odd.service.restore()).equal(
      'the unlock ledger could not be read (gone), so every device is asked to unlock again',
    );
  });

  it('should still unlock when the ledger cannot be written, costing only the next restart', async () => {
    // Arrange
    const unlocks = new MemoryUnlockLedger();
    unlocks.failWrite = new Error('disk full');
    const { service, clock } = fixture({ settings: { unlockOnOpen: true }, unlocks });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    clock.now += HOUR_MS;
    await service.unlockOptions(remote(), ORIGIN);

    // Act
    const granted = await service.unlock(remote(), await nextAssertion(authenticator, 1));

    // Assert
    should(granted.ok).be.true();
    should(service.unlockRequired(phone)).be.false();
    should(unlocks.writes).equal(1);
    should(unlocks.stored.size).equal(0);
  });

  it('should restore nothing, and say nothing, without a ledger', async () => {
    // Arrange
    const { service } = fixture({ settings: { unlockOnOpen: true } });

    // Act / Assert
    should(await service.restore()).be.undefined();
    should(service.unlockRequired(phone)).be.true();
  });
});

describe('StepUpService key rotation (B6)', () => {
  const ROTATION = { deviceKey: NEW_KEY, proof: PROOF };
  const DUE_AT = PAIRED_AT_MS + 30 * DAY_MS;

  /** An enrolled phone whose key was put in place at pairing, `daysIn` days ago by the case's clock. */
  async function enrolled(daysIn: number, rotation: FakeRotation = new FakeRotation(PAIRED_AT_MS)) {
    const world = fixture({ rotation, settings: { deviceKeyRotationDays: 30 } });
    const authenticator = await es256Authenticator();
    await enrol(world.service, authenticator);
    world.clock.now = PAIRED_AT_MS + daysIn * DAY_MS;
    return { ...world, rotation, authenticator };
  }

  const assertWith = (authenticator: Authenticator, signCount: number) =>
    assertionBody(authenticator, { auth: { signCount }, storedCount: signCount - 1 });

  describe('when a key is due', () => {
    it('should name nothing without settings', () => {
      // Arrange
      const { service } = fixture({ rotation: new FakeRotation(PAIRED_AT_MS) });

      // Act / Assert
      should(service.rotateBy(phone.deviceId)).be.undefined();
    });

    it('should name nothing without a rotation port', () => {
      // Arrange
      const { service } = fixture({ withSettings: true });

      // Act / Assert
      should(service.rotateBy(phone.deviceId)).be.undefined();
    });

    it('should name nothing for a device whose key has no issue time', () => {
      // Arrange
      const { service } = fixture({ withSettings: true, rotation: new FakeRotation(undefined) });

      // Act / Assert
      should(service.rotateBy(phone.deviceId)).be.undefined();
    });

    it('should name the issue time plus the period in days', () => {
      // Arrange
      const { service } = fixture({
        settings: { deviceKeyRotationDays: 7 },
        rotation: new FakeRotation(PAIRED_AT_MS),
      });

      // Act / Assert
      should(service.rotateBy(phone.deviceId)).equal(PAIRED_AT_MS + 7 * DAY_MS);
    });
  });

  it('should step up without a rotation while the key is not yet due', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(29);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const stepped = await service.stepUp(inSession(), await assertWith(authenticator, 1));

    // Assert
    should(stepped.ok && stepped.value.keyRotated).be.undefined();
    should(rotation.rotated).eql([]);
    should(rotation.verified).eql([]);
  });

  it('R250 should refuse a step-up with rotation-required once the key is due, and not spend the challenge', async () => {
    // Arrange
    const { clock, service, authenticator, rotation } = await enrolled(30);
    should(clock.now).equal(DUE_AT);
    await service.stepUpOptions(inSession(), ORIGIN);
    const body = await assertWith(authenticator, 1);

    // Act
    const refused = await service.stepUp(inSession(), body);
    const followUp = await service.stepUp(inSession(), { ...body, rotation: ROTATION });

    // Assert
    should(refused).eql({ ok: false, refusal: 'rotation-required' });
    should(followUp.ok).be.true();
    should(rotation.rotated).have.length(1);
  });

  it('should refuse a step-up with rotation-required past the due instant too', async () => {
    // Arrange
    const { service, authenticator } = await enrolled(45);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const refused = await service.stepUp(inSession(), await assertWith(authenticator, 1));

    // Assert
    should(refused).eql({ ok: false, refusal: 'rotation-required' });
    should(service.held(phone)).be.false();
  });

  it('R248 should rotate the key inside the step-up, reporting keyRotated and swapping with the session’s transcript', async () => {
    // Arrange
    const { clock, service, authenticator, rotation } = await enrolled(31);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const stepped = await service.stepUp(inSession(), {
      ...(await assertWith(authenticator, 1)),
      rotation: ROTATION,
    });

    // Assert
    should(stepped).eql({
      ok: true,
      value: { expiresAt: new Date(clock.now + STEP_UP_TTL_SECONDS * 1_000).toISOString(), keyRotated: true },
    });
    should(rotation.verified).eql([
      { transcriptHash: TRANSCRIPT, deviceId: phone.deviceId, deviceKey: NEW_KEY, proof: PROOF },
    ]);
    should(rotation.rotated).eql([
      { deviceId: phone.deviceId, deviceKey: NEW_KEY, transcriptHash: TRANSCRIPT, appSession: phone.appSession },
    ]);
    should(service.held(phone)).be.true();
  });

  it('should accept a rotation before the key is due, because a client may rotate early', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(1);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const stepped = await service.stepUp(inSession(), {
      ...(await assertWith(authenticator, 1)),
      rotation: ROTATION,
    });

    // Assert
    should(stepped).match({ ok: true, value: { keyRotated: true } });
    should(rotation.rotated).have.length(1);
  });

  it('should refuse a rotation whose proof does not verify, never swap, and keep the challenge', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(31);
    rotation.verdict = false;
    await service.stepUpOptions(inSession(), ORIGIN);
    const body = await assertWith(authenticator, 1);

    // Act
    const refused = await service.stepUp(inSession(), { ...body, rotation: ROTATION });
    rotation.verdict = true;
    const retried = await service.stepUp(inSession(), { ...body, rotation: ROTATION });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
    should(rotation.rotated).have.length(1);
    should(retried.ok).be.true();
  });

  it('should refuse a rotation sent outside a session, since there is no transcript to prove it against', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(31);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const refused = await service.stepUp(remote(), {
      ...(await assertWith(authenticator, 1)),
      rotation: ROTATION,
    });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
    should(rotation.verified).eql([]);
    should(rotation.rotated).eql([]);
  });

  it('should refuse a rotation when the machine has no rotation port', async () => {
    // Arrange
    const { service } = fixture({ withSettings: true });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const refused = await service.stepUp(inSession(), {
      ...(await assertWith(authenticator, 1)),
      rotation: ROTATION,
    });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
  });

  it('should not swap the key when the passkey answer itself does not check out', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(31);
    await service.stepUpOptions(inSession(), ORIGIN);
    const body = await assertWith(authenticator, 1);

    // Act
    const refused = await service.stepUp(inSession(), { ...body, signature: 'A', rotation: ROTATION });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-verified' });
    should(rotation.rotated).eql([]);
    should(service.held(phone)).be.false();
  });

  it('should refuse with not-a-device and grant nothing when the device was revoked before the swap', async () => {
    // Arrange
    const { service, authenticator, rotation } = await enrolled(31);
    rotation.swapped = false;
    await service.stepUpOptions(inSession(), ORIGIN);

    // Act
    const refused = await service.stepUp(inSession(), {
      ...(await assertWith(authenticator, 1)),
      rotation: ROTATION,
    });

    // Assert
    should(refused).eql({ ok: false, refusal: 'not-a-device' });
    should(service.held(phone)).be.false();
  });

  describe('inside an unlock', () => {
    /** An enrolled phone on a machine that unlocks on opening, its unlock long lapsed by the case's clock. */
    async function unlocking(daysIn: number) {
      const rotation = new FakeRotation(PAIRED_AT_MS);
      const world = fixture({ rotation, settings: { deviceKeyRotationDays: 30, unlockOnOpen: true } });
      const authenticator = await es256Authenticator();
      await enrol(world.service, authenticator);
      world.clock.now = PAIRED_AT_MS + daysIn * DAY_MS;
      return { ...world, rotation, authenticator };
    }

    it('should unlock without a rotation while the key is not yet due', async () => {
      // Arrange
      const { service, authenticator, rotation } = await unlocking(29);
      await service.unlockOptions(inSession(), ORIGIN);

      // Act
      const granted = await service.unlock(inSession(), await assertWith(authenticator, 1));

      // Assert
      should(granted.ok && granted.value.keyRotated).be.undefined();
      should(rotation.rotated).eql([]);
      should(service.unlockRequired(phone)).be.false();
    });

    it('should refuse an unlock with rotation-required once the key is due, keep the challenge, and leave the device locked', async () => {
      // Arrange
      const { service, authenticator, rotation } = await unlocking(30);
      await service.unlockOptions(inSession(), ORIGIN);
      const body = await assertWith(authenticator, 1);

      // Act
      const refused = await service.unlock(inSession(), body);
      const lockedAfterRefusal = service.unlockRequired(phone);
      const followUp = await service.unlock(inSession(), { ...body, rotation: ROTATION });

      // Assert
      should(refused).eql({ ok: false, refusal: 'rotation-required' });
      should(lockedAfterRefusal).be.true();
      should(followUp.ok).be.true();
      should(rotation.rotated).have.length(1);
    });

    it('should rotate the key in the unlock, answering keyRotated, with the session’s transcript', async () => {
      // Arrange
      const { clock, service, authenticator, rotation } = await unlocking(31);
      await service.unlockOptions(inSession(), ORIGIN);

      // Act
      const granted = await service.unlock(inSession(), {
        ...(await assertWith(authenticator, 1)),
        rotation: ROTATION,
      });

      // Assert
      should(granted).eql({
        ok: true,
        value: { unlockedUntil: new Date(clock.now + 8 * HOUR_MS).toISOString(), keyRotated: true },
      });
      should(rotation.verified).eql([
        { transcriptHash: TRANSCRIPT, deviceId: phone.deviceId, deviceKey: NEW_KEY, proof: PROOF },
      ]);
      should(rotation.rotated).eql([
        { deviceId: phone.deviceId, deviceKey: NEW_KEY, transcriptHash: TRANSCRIPT, appSession: phone.appSession },
      ]);
      should(service.unlockRequired(phone)).be.false();
    });

    it('should refuse a rotation whose proof does not verify, never swap, and keep the device locked', async () => {
      // Arrange
      const { service, authenticator, rotation } = await unlocking(31);
      rotation.verdict = false;
      await service.unlockOptions(inSession(), ORIGIN);

      // Act
      const refused = await service.unlock(inSession(), {
        ...(await assertWith(authenticator, 1)),
        rotation: ROTATION,
      });

      // Assert
      should(refused).eql({ ok: false, refusal: 'not-verified' });
      should(rotation.rotated).eql([]);
      should(service.unlockRequired(phone)).be.true();
    });

    it('should refuse with not-a-device and leave the device locked when it was revoked before the swap', async () => {
      // Arrange
      const { service, authenticator, rotation } = await unlocking(31);
      rotation.swapped = false;
      await service.unlockOptions(inSession(), ORIGIN);

      // Act
      const refused = await service.unlock(inSession(), {
        ...(await assertWith(authenticator, 1)),
        rotation: ROTATION,
      });

      // Assert
      should(refused).eql({ ok: false, refusal: 'not-a-device' });
      should(service.unlockRequired(phone)).be.true();
    });

    it('should not swap the key when the passkey answer itself does not check out', async () => {
      // Arrange
      const { service, authenticator, rotation } = await unlocking(31);
      await service.unlockOptions(inSession(), ORIGIN);
      const body = await assertWith(authenticator, 1);

      // Act
      const refused = await service.unlock(inSession(), { ...body, signature: 'A', rotation: ROTATION });

      // Assert
      should(refused).eql({ ok: false, refusal: 'not-verified' });
      should(rotation.rotated).eql([]);
    });
  });
});

describe('StepUpService stored proofs (approve-sign-in-rule: a derived challenge, a kept assertion)', () => {
  /** The staged rule the proof is kept for: its id names the proof; the derived challenge binds its bytes. */
  const STAGE = `srs_${'e'.repeat(24)}` as const;
  /** A paste rule's bound digest, for the proofs that must never count as a rule's. */
  const BOUND = 'e'.repeat(64);
  /**
   * The challenge DERIVED from the staged body (`signInRuleChallenge(nonce, subject)`). The software authenticator signs
   * over {@link CHALLENGE}, so that is the derived one; once the passkey is registered the daemon's own draw is
   * {@link CONFIRM}, which no assertion here answers, so a ceremony that verifies proves the derived challenge was issued.
   */
  const DERIVED = CHALLENGE;
  const ANOTHER = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);

  const steppedUpFor = async (signCount = 5, offline = true) => {
    const world = fixture({ challenges: [CHALLENGE, CONFIRM], offline });
    const authenticator = await es256Authenticator();
    await enrol(world.service, authenticator);
    world.registry.forgetDevice(phone.deviceId);
    const options = await world.service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED);
    const sent = await assertionBody(authenticator, { auth: { signCount } });
    const stepped = await world.service.stepUp(remote(), sent);
    return { ...world, authenticator, options, sent, stepped };
  };

  it('should issue exactly the derived challenge for a stored-proof act, never its own draw', async () => {
    // Act
    const { options, stepped } = await steppedUpFor();

    // Assert
    should(options).eql({
      ok: true,
      value: {
        challenge: toBase64Url(DERIVED),
        rpId: relyingPartyIdFor(ORIGIN),
        allowCredentials: [{ type: 'public-key', id: toBase64Url(CREDENTIAL_ID) }],
        timeout: PASSKEY_CHALLENGE_TTL_SECONDS * 1_000,
      },
    });
    should(stepped.ok).be.true();
  });

  it('should require the derived challenge for a stored-proof act and refuse one for every other act', async () => {
    // Arrange
    const { service } = fixture();
    await enrol(service, await es256Authenticator());
    type Loose = (
      caller: StepUpCaller,
      origin: string,
      act?: string,
      bound?: string,
      challenge?: Uint8Array,
    ) => ReturnType<StepUpService['stepUpOptions']>;
    const ask = service.stepUpOptions.bind(service) as unknown as Loose;

    // Act
    const outcomes = [
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, '', DERIVED),
      // Bound to anything but a well-formed stage of its own kind: a digest, a retired kind of stage.
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, BOUND, DERIVED),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, `tps_${'e'.repeat(24)}`, DERIVED),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED.subarray(1)),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE, new Uint8Array(33)),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.addTwoFactorKey, BOUND, DERIVED),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.approvePasteRule, BOUND, DERIVED),
      await ask(remote(), ORIGIN, STEP_UP_ACTS.registryInstall, undefined, DERIVED),
      await ask(remote(), ORIGIN, undefined, undefined, DERIVED),
    ];

    // Assert
    should(outcomes).eql(outcomes.map(() => ({ ok: false, refusal: 'not-verified' })));
  });

  it('should keep the verified assertion with the bound grant, and hand it over once to its own claim', async () => {
    // Act
    const { service, sent } = await steppedUpFor();

    // Assert — the exact bytes the authenticator signed, the credential this device holds, nothing else
    should(
      service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, `srs_${'f'.repeat(24)}`, DERIVED),
    ).be.undefined();
    should(
      service.claimStoredProof({ ...phone, appSession: 'tab-two' }, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED),
    ).be.undefined();
    // @ts-expect-error — a kept proof is claimed by its stage, never by anything else
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, BOUND, DERIVED)).be.undefined();
    // A commit of other bytes derives another challenge: it is handed nothing, and the proof is not spent.
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, ANOTHER)).be.undefined();
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).eql({
      deviceId: phone.deviceId,
      credentialId: toBase64Url(CREDENTIAL_ID),
      clientDataJSON: sent.clientDataJSON,
      authenticatorData: sent.authenticatorData,
      signature: sent.signature,
    });
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).be.undefined();
  });

  it('should never let a fresh claim, a window or an unlock see a stored proof', async () => {
    // Act
    const { service } = await steppedUpFor();

    // Assert
    should(service.held(phone)).be.false();
    should(service.freshlyHeld(phone)).be.false();
    should(service.claimFresh(phone)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePasteRule, BOUND)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.addTwoFactorKey, BOUND)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePasteRule, STAGE)).be.false();
    // @ts-expect-error — a stored-proof act is claimed only as a stored proof
    should(service.claimFresh(phone, STEP_UP_ACTS.approveSignInRule, STAGE)).be.false();
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).not.be.undefined();
  });

  it("should never store an ordinary bound proof as a rule's", async () => {
    // Arrange — a paste rule's proof
    const { service, registry } = fixture();
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    registry.forgetDevice(phone.deviceId);

    // Act
    await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.approvePasteRule, BOUND);
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator, { auth: { signCount: 5 } }));

    // Assert
    should(stepped.ok).be.true();
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).be.undefined();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePasteRule, BOUND)).be.true();
  });

  it('should take a plugin approval only from a passkey proved for that plugin and hash, with the unlock off (owner ruling 2026-12-17)', async () => {
    // Arrange — the unlock is off and no per-act switch is on: the step-up is held, yet the lasting act still wants its proof.
    const { service, registry } = fixture({ settings: { unlockOnOpen: false, stepUpOnActions: false } });
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    registry.forgetDevice(phone.deviceId);
    const hash = 'b'.repeat(64);
    should(service.held(phone)).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `standup@${hash}`)).be.false();

    // Act
    await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.approvePlugin, `standup@${hash}`);
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator, { auth: { signCount: 5 } }));

    // Assert — only that plugin at that hash, and once
    should(stepped.ok).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `other@${hash}`)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `standup@${'c'.repeat(64)}`)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePasteRule, BOUND)).be.false();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `standup@${hash}`)).be.true();
    should(service.claimFresh(phone, STEP_UP_ACTS.approvePlugin, `standup@${hash}`)).be.false();
  });

  it('should refuse the ceremony, keeping nothing, when what it would keep does not fit a stored proof', async () => {
    // Arrange — a passkey on file under an id longer than a stored proof may carry
    const { service, store, registry } = fixture({ challenges: [CONFIRM] });
    const authenticator = await es256Authenticator();
    const longId = 'A'.repeat(1_400);
    store.rows.push({
      credentialId: longId,
      deviceId: phone.deviceId,
      algorithm: authenticator.algorithm,
      publicKeySpki: toBase64Url(authenticator.spki),
      signCount: 0,
      origin: ORIGIN,
      createdAt: new Date(PAIRED_AT_MS).toISOString(),
    });
    registry.forgetDevice(phone.deviceId);

    // Act
    await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED);
    const stepped = await service.stepUp(
      remote(),
      await assertionBody(authenticator, { auth: { signCount: 5 } }, longId),
    );

    // Assert — refused rather than keeping less than was verified
    should(stepped).eql({ ok: false, refusal: 'not-verified' });
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).be.undefined();
  });

  it('should keep the live ceremony as it was: a counter that did not move keeps nothing', async () => {
    // Arrange — a passkey whose counter already stands at 5
    const { service, store, registry, audited } = fixture();
    const authenticator = await es256Authenticator();
    await enrol(service, authenticator);
    registry.forgetDevice(phone.deviceId);
    store.rows = store.rows.map(row => ({ ...row, signCount: 5 }));

    // Act
    await service.stepUpOptions(remote(), ORIGIN, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED);
    const stepped = await service.stepUp(remote(), await assertionBody(authenticator, { auth: { signCount: 5 } }));

    // Assert
    should(stepped).eql({ ok: false, refusal: 'not-verified' });
    should(service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED)).be.undefined();
    should(audited.some(entry => entry.changes.includes(`passkey.counter-refused=${phone.deviceId}`))).be.true();
  });

  describe('checking a kept proof again (verifyStoredProof)', () => {
    const claimed = async (offline = true) => {
      const world = await steppedUpFor(5, offline);
      const proof = world.service.claimStoredProof(phone, STEP_UP_ACTS.approveSignInRule, STAGE, DERIVED);
      if (proof === undefined) throw new Error('the ceremony kept no proof');
      return { ...world, proof };
    };

    it('should verify the kept proof against its derived challenge, as often as it is asked', async () => {
      // Arrange
      const { service, proof } = await claimed();

      // Act + Assert — the counter on file has moved past it since, and that does not matter offline
      should(await service.verifyStoredProof(proof, DERIVED)).be.true();
      should(await service.verifyStoredProof(proof, DERIVED)).be.true();
    });

    it('should refuse a kept proof that was edited, re-aimed, unverified, forged, or whose passkey is gone', async () => {
      // Arrange
      const { service, authenticator, proof } = await claimed();
      const other = await es256Authenticator();
      const reSigned = async (overrides: Parameters<typeof assertion>[1], by: Authenticator = authenticator) => {
        const made = await assertionBody(by, overrides);
        return { ...proof, ...made, credentialId: proof.credentialId };
      };
      // The same fields in another order: everything a reader checks still matches, only the signed bytes changed.
      const editedClient = toBase64Url(
        new TextEncoder().encode(
          JSON.stringify({ challenge: toBase64Url(DERIVED), type: 'webauthn.get', origin: ORIGIN, crossOrigin: false }),
        ),
      );

      // Act + Assert
      const refused: [string, typeof proof][] = [
        ['an edited clientDataJSON', { ...proof, clientDataJSON: editedClient }],
        [
          'signed for another challenge (another rule)',
          await reSigned({ client: clientData('webauthn.get', { challenge: toBase64Url(ANOTHER) }) }),
        ],
        [
          "made at another origin this daemon serves, not the passkey's own",
          await reSigned({ client: clientData('webauthn.get', { origin: OTHER_ORIGIN }) }),
        ],
        ['no user verification', await reSigned({ auth: { flags: 0x01 } })],
        ["another key under this credential's id", await reSigned({}, other)],
        ['a bad signature', { ...proof, signature: toBase64Url(new Uint8Array(70)) }],
        ["another device presenting this device's credential", { ...proof, deviceId: laptop.deviceId }],
        ['a credential this device does not hold', { ...proof, credentialId: toBase64Url(SECOND_ID) }],
      ];
      for (const [why, candidate] of refused)
        should(await service.verifyStoredProof(candidate, DERIVED)).be.false(`${why} verified`);
      should(await service.verifyStoredProof(proof, ANOTHER)).be.false();
      // …while the genuine one still verifies.
      should(await service.verifyStoredProof(proof, DERIVED)).be.true();
    });

    it('should refuse a kept proof whose bytes, or whose passkey on file, do not decode', async () => {
      // Arrange
      const { service, store, proof } = await claimed();
      const undecodable = 'Y';

      // Act + Assert — each field the check decodes, and the public key the registry holds now
      for (const field of ['clientDataJSON', 'authenticatorData', 'signature'] as const)
        should(await service.verifyStoredProof({ ...proof, [field]: undecodable }, DERIVED)).be.false(field);
      store.rows = store.rows.map(row => ({ ...row, publicKeySpki: undecodable }));
      should(await service.verifyStoredProof(proof, DERIVED)).be.false('publicKeySpki');
    });

    it('should refuse a kept proof once its device is no longer paired, even with its passkeys still on file', async () => {
      // Arrange — a revocation whose passkey purge failed: the grant is gone, the passkeys are not
      const { service, store, directory, proof } = await claimed();

      // Act
      directory.paired = false;

      // Assert
      should(await store.list(phone.deviceId)).have.length(1);
      should(await service.verifyStoredProof(proof, DERIVED)).be.false();
    });

    it('should refuse a kept proof once its device is forgotten and its passkeys with it', async () => {
      // Arrange
      const { service, proof } = await claimed();

      // Act
      await service.forgetDevice(phone.deviceId);

      // Assert
      should(await service.verifyStoredProof(proof, DERIVED)).be.false();
    });

    it('should verify no kept proof on a verifier that cannot check one offline', async () => {
      // Arrange — the live ceremony still runs and keeps the proof; only the offline check is missing
      const { service, proof } = await claimed(false);

      // Act + Assert
      should(await service.verifyStoredProof(proof, DERIVED)).be.false();
    });
  });

  describe('the passkeys-changed signal', () => {
    it('should answer the removal without waiting past its bound on a listener that hangs, and report it', async () => {
      // Arrange — one listener that never settles, one that answers at once
      const failures: unknown[] = [];
      const signal = new PasskeysChangedSignal(
        after,
        (error, change) => failures.push([String(error), change.cause]),
        20,
      );
      const { service } = fixture({ passkeysChanged: signal });
      const heard: string[] = [];
      signal.subscribe(() => new Promise<void>(() => undefined));
      signal.subscribe(change => {
        heard.push(change.cause);
      });

      // Act
      await service.forgetDevice(phone.deviceId);

      // Assert — the removal answered, every listener heard it, and the hung one was reported
      should(heard).eql(['device-forgotten']);
      should(failures).eql([
        [
          'PasskeysChangedListenerTimedOut: a passkeys-changed listener had not finished after 20 ms; the removal answered without it',
          'device-forgotten',
        ],
      ]);
    });

    it('should fire after a device is forgotten, once its passkeys are gone', async () => {
      // Arrange
      const signal = new PasskeysChangedSignal(after);
      const { service, store } = fixture({ passkeysChanged: signal });
      await enrol(service, await es256Authenticator());
      const heard: { change: PasskeysChange; passkeysLeft: number }[] = [];
      signal.subscribe(async change => {
        heard.push({ change, passkeysLeft: (await store.list(phone.deviceId)).length });
      });

      // Act
      await service.forgetDevice(phone.deviceId);

      // Assert
      should(heard).eql([{ change: { cause: 'device-forgotten', deviceId: phone.deviceId }, passkeysLeft: 0 }]);
    });

    it('should report a failing listener and still tell the rest, without failing the removal', async () => {
      // Arrange
      const failures: unknown[] = [];
      const signal = new PasskeysChangedSignal(after, (error, change) => failures.push([String(error), change.cause]));
      const { service } = fixture({ passkeysChanged: signal });
      const heard: string[] = [];
      signal.subscribe(() => {
        throw new Error('rules could not be read');
      });
      const stop = signal.subscribe(change => {
        heard.push(change.cause);
      });

      // Act
      await service.forgetDevice(phone.deviceId);
      stop();
      await service.forgetDevice(laptop.deviceId);

      // Assert
      should(heard).eql(['device-forgotten']);
      should(failures).eql([
        ['Error: rules could not be read', 'device-forgotten'],
        ['Error: rules could not be read', 'device-forgotten'],
      ]);
    });
  });
});

describe('U-P: a freshly paired FIRST device adds its passkey, and nobody else can add one outside a window', () => {
  const DAY = 86_400_000;
  const TEN_MINUTES = PASSKEY_REGISTRATION_WINDOW_SECONDS * 1_000;

  it('UP-1 should let the first paired device add its passkey inside the ten minutes after pairing, with no other device', async () => {
    // Arrange — the only paired device, one minute after pairing
    const { service, store } = fixture();

    // Act
    const view = await service.view(remote());
    const added = await enrol(service, await es256Authenticator());

    // Assert
    should(view.ok && view.value.registration).equal('first-window');
    should(view.ok && view.value.deviceName).equal('Phone');
    should(added.ok).be.true();
    should(store.rows.map(row => row.deviceId)).eql([phone.deviceId]);
  });

  it('UP-2 should refuse a device with no passkey and no window at view, options and registration, and store nothing', async () => {
    // Arrange — paired a day ago; the owner has opened nothing
    const { service, store, audited } = fixture({ nowMs: PAIRED_AT_MS + DAY });

    // Act
    const view = await service.view(remote());
    const options = await service.registrationOptions(remote(), ORIGIN);
    const added = await service.register(remote(), await registrationBody(await es256Authenticator()));

    // Assert — the view still names the device, so the screen can print the owner's exact command
    should(view).eql({ ok: true, value: { passkeys: [], deviceName: 'Phone', registration: 'closed' } });
    should(options).eql({ ok: false, refusal: 'registration-closed' });
    should(added).eql({ ok: false, refusal: 'registration-closed' });
    should(store.rows).eql([]);
    should(audited).eql([]);
  });

  it('UP-2b should tell the device which client program this machine runs, so the printed command reaches THIS daemon', async () => {
    // Arrange — a preview machine whose client is `fy5`, and an older one that names none
    const preview = fixture({ nowMs: PAIRED_AT_MS + DAY, clientName: 'fy5' });
    const older = fixture({ nowMs: PAIRED_AT_MS + DAY });

    // Act
    const named = await preview.service.view(remote());
    const unnamed = await older.service.view(remote());

    // Assert
    should(named).eql({
      ok: true,
      value: { passkeys: [], deviceName: 'Phone', clientName: 'fy5', registration: 'closed' },
    });
    should(unnamed.ok && unnamed.value.clientName).be.undefined();
  });

  it('UP-3 should refuse a caller that is not a paired device, whether or not it is on the host, and open nothing for it', async () => {
    // Arrange
    const { service, store, audited } = fixture({ nowMs: PAIRED_AT_MS + DAY });
    const authenticator = await es256Authenticator();
    const strangers: StepUpCaller[] = [{ hostLocal: false }, { hostLocal: true }];

    for (const stranger of strangers) {
      // Act
      const outcomes = [
        await service.view(stranger),
        await service.registrationOptions(stranger, ORIGIN),
        await service.register(stranger, await registrationBody(authenticator)),
      ];

      // Assert
      should(outcomes).eql(outcomes.map(() => ({ ok: false, refusal: 'not-a-device' })));
    }
    should(await service.reopenRegistration({ hostLocal: false }, phone.deviceId)).eql({
      ok: false,
      refusal: 'not-at-machine',
    });
    should(store.rows).eql([]);
    should(audited).eql([]);
  });

  it('UP-4 should bind a window the owner opened to ONE device: another device is still refused', async () => {
    // Arrange — both devices paired a day ago, the owner opens the LAPTOP's window
    const { service, store } = fixture({ nowMs: PAIRED_AT_MS + DAY });
    await service.reopenRegistration({ hostLocal: true, actor: 'admin-cli' }, laptop.deviceId);

    // Act
    const phoneView = await service.view(remote());
    const phoneOptions = await service.registrationOptions(remote(), ORIGIN);
    const phoneAdded = await service.register(remote(), await registrationBody(await es256Authenticator()));
    const laptopView = await service.view(remote(laptop));

    // Assert
    should(phoneView.ok && phoneView.value.registration).equal('closed');
    should(phoneOptions).eql({ ok: false, refusal: 'registration-closed' });
    should(phoneAdded).eql({ ok: false, refusal: 'registration-closed' });
    should(laptopView.ok && laptopView.value.registration).equal('reopened');
    should(store.rows).eql([]);
  });

  it('UP-5 should refuse at registration a passkey whose window expired between the options and the answer', async () => {
    // Arrange — the owner opens the phone's window; options are issued with a minute to spare
    const { clock, service, store } = fixture({ nowMs: PAIRED_AT_MS + DAY });
    await service.reopenRegistration({ hostLocal: true }, phone.deviceId);
    clock.now += TEN_MINUTES - 60_000;
    const options = await service.registrationOptions(remote(), ORIGIN);
    clock.now += 60_000;

    // Act
    const added = await service.register(remote(), await registrationBody(await es256Authenticator()));
    const view = await service.view(remote());

    // Assert
    should(options.ok).be.true();
    should(added).eql({ ok: false, refusal: 'registration-closed' });
    should(view.ok && view.value.registration).equal('closed');
    should(store.rows).eql([]);
  });

  it('UP-6 should spend an owner-opened window on one passkey: the next add needs a confirmation, not another window', async () => {
    // Arrange
    const { service } = fixture({ nowMs: PAIRED_AT_MS + DAY });
    await service.reopenRegistration({ hostLocal: true }, phone.deviceId);

    // Act
    const first = await enrol(service, await es256Authenticator());
    const after = await service.view(remote());

    // Assert
    should(first.ok).be.true();
    should(after.ok && after.value.registration).equal('confirm-existing');
  });
});
