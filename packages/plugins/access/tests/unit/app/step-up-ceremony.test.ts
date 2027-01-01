/**
 * The step-up ceremony for one machine: options, the passkey sheet, the verdict — in that order, with the
 * app's origin — and the one sentence a person reads when it does not work.
 */

import { afterEach, beforeEach, describe, it } from 'bun:test';
import { STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import should from 'should';
import type { z } from 'zod';
import { type DaemonConnection, daemonConnection, FyHttpError, toBase64Url } from '../../../app/shell-grants.ts';
import { type CredentialsPort, PasskeyCeremonyError, passkeySentence } from '@ferretry/app';
import {
  addPasskeyCeremony,
  browserCredentials,
  describeStepUpFailure,
  firstPasskeyOffer,
  NO_PASSKEY_ON_ANOTHER_BUILD,
  ownerCommandOffer,
  unlockCeremony,
  stepUpCeremony,
} from '../../../app/lib/step-up-ceremony.ts';
import { HOSTED_APP_ORIGIN } from '../../../contract/index.ts';
import type { StepUpClient } from '../../../app/lib/step-up-client.ts';

const ORIGIN = 'https://ferretry.pages.dev';
const INSTANT = '2026-10-13T10:00:00.000Z';
const daemon = daemonConnection({ daemonId: 'daemon-one', baseUrl: 'https://one.example', deviceId: 'device-one' });
const buffer = (...values: number[]) => Uint8Array.from(values).buffer as ArrayBuffer;

describe('running the ceremony', () => {
  // Bun has no WebAuthn, and the ceremony asks the global whether this browser does.
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  it('should fetch options, show the passkey sheet, then submit — in that order, at the app origin', async () => {
    // Arrange
    const order: string[] = [];
    const bodies: unknown[] = [];
    const asked: DaemonConnection[] = [];
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> => {
        order.push(path);
        bodies.push(JSON.parse(String(init?.body)));
        return schema.parse(
          path === '/v1/step-up/options'
            ? {
                challenge: toBase64Url(new Uint8Array(32).fill(5)),
                rpId: 'ferretry.pages.dev',
                allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
                timeout: 60_000,
              }
            : { expiresAt: INSTANT },
        );
      },
    };
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () => {
        order.push('passkey sheet');
        return {
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
        } as unknown as Credential;
      },
    };
    const run = stepUpCeremony({
      client: async connection => {
        asked.push(connection);
        return client;
      },
      credentials,
      origin: ORIGIN,
    });

    // Act
    await run(daemon);
    await run(daemon, STEP_UP_ACTS.registryInstall);

    // Assert
    should(asked).eql([daemon, daemon]);
    should(order.slice(0, 3)).eql(['/v1/step-up/options', 'passkey sheet', '/v1/step-up']);
    should(bodies[0]).eql({ origin: ORIGIN });
    should(bodies[2]).eql({ origin: ORIGIN, act: 'registry-install' });
    should(bodies[1]).eql({
      credentialId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
      clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
      authenticatorData: toBase64Url(Uint8Array.of(1, 2, 3)),
      signature: toBase64Url(Uint8Array.of(4, 5)),
    });
  });
});

describe('point 170: the minute of a passkey this page saw', () => {
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });
  const SUBJECT = `ad_${'a'.repeat(64)}` as never;
  /** A machine of its own per row (the page's memory of a passkey is kept per machine); the daemon answers the minute as told. */
  function machine(id: string, minuteAnswers: boolean) {
    const paths: string[] = [];
    let sheets = 0;
    const connection = daemonConnection({ daemonId: id, baseUrl: 'https://m.example', deviceId: 'device-m' });
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        if (path === '/v1/step-up/minute' && !minuteAnswers)
          throw new Error('no passkey of this device stood in the last minute');
        return schema.parse(
          path === '/v1/step-up/options'
            ? {
                challenge: toBase64Url(new Uint8Array(32).fill(5)),
                rpId: 'ferretry.pages.dev',
                allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
                timeout: 60_000,
              }
            : { expiresAt: INSTANT },
        );
      },
    };
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () => {
        sheets += 1;
        return {
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
        } as unknown as Credential;
      },
    };
    const run = stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN });
    return { connection, run, paths, sheets: () => sheets };
  }

  it('asks the daemon for the minute first, and raises no second passkey sheet when it says yes', async () => {
    const m = machine('daemon-minute-yes', true);
    await m.run(m.connection); // the passkey this page saw
    await m.run(m.connection, STEP_UP_ACTS.approveAccountDefault, SUBJECT);
    should(m.sheets()).equal(1);
    should(m.paths).eql(['/v1/step-up/options', '/v1/step-up', '/v1/step-up/minute']);
  });

  it('falls through to the passkey when the daemon refuses the minute', async () => {
    const m = machine('daemon-minute-no', false);
    await m.run(m.connection);
    await m.run(m.connection, STEP_UP_ACTS.approveAccountDefault, SUBJECT);
    should(m.sheets()).equal(2);
    should(m.paths).eql([
      '/v1/step-up/options',
      '/v1/step-up',
      '/v1/step-up/minute',
      '/v1/step-up/options',
      '/v1/step-up',
    ]);
  });

  it('never asks for the minute before this page itself saw a passkey', async () => {
    const m = machine('daemon-minute-unseen', true);
    await m.run(m.connection, STEP_UP_ACTS.approveAccountDefault, SUBJECT);
    should(m.paths).eql(['/v1/step-up/options', '/v1/step-up']);
    should(m.sheets()).equal(1);
  });
});

describe('adding a passkey', () => {
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  const registrationOptions = {
    challenge: toBase64Url(new Uint8Array(32).fill(1)),
    rp: { id: 'ferretry.pages.dev', name: 'Ferretry' },
    user: { id: toBase64Url(Uint8Array.of(9)), name: 'phone', displayName: 'Phone' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    excludeCredentials: [],
    timeout: 60_000,
  };
  const confirmOptions = {
    challenge: toBase64Url(new Uint8Array(32).fill(5)),
    rpId: 'ferretry.pages.dev',
    allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
    timeout: 60_000,
  };

  const rig = (options: Record<string, unknown>, assertion: () => Promise<Credential | null> = defaultAssertion) => {
    const order: string[] = [];
    const bodies: unknown[] = [];
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> => {
        order.push(path);
        if (init?.body !== undefined) bodies.push(JSON.parse(String(init.body)));
        return schema.parse(
          path === '/v1/passkeys/options' ? options : { id: 'AQID', origin: ORIGIN, createdAt: INSTANT },
        );
      },
    };
    const credentials: CredentialsPort = {
      create: async () => {
        order.push('create');
        return {
          type: 'public-key',
          rawId: buffer(1, 2, 3),
          response: { clientDataJSON: buffer(4), attestationObject: buffer(5) },
        } as unknown as Credential;
      },
      get: async () => {
        order.push('get');
        return await assertion();
      },
    };
    return { order, bodies, client, credentials };
  };

  const defaultAssertion = async (): Promise<Credential> =>
    ({
      type: 'public-key',
      rawId: buffer(0xaa, 0xbb),
      response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
    }) as unknown as Credential;

  it('should confirm with the held passkey, then create, and send the confirmation in the registration', async () => {
    // Arrange
    const { order, bodies, client, credentials } = rig({ ...registrationOptions, confirm: confirmOptions });

    // Act
    const added = await addPasskeyCeremony(credentials, client, ORIGIN);

    // Assert
    should(order).eql(['/v1/passkeys/options', 'get', 'create', '/v1/passkeys']);
    should(bodies[1]).eql({
      credentialId: 'AQID',
      clientDataJSON: 'BA',
      attestationObject: 'BQ',
      confirmation: {
        credentialId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
        clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
        authenticatorData: toBase64Url(Uint8Array.of(1, 2, 3)),
        signature: toBase64Url(Uint8Array.of(4, 5)),
      },
    });
    should(added.id).equal('AQID');
  });

  it('should ask for no assertion and send no confirmation when the options carry no confirm', async () => {
    // Arrange
    const { order, bodies, client, credentials } = rig(registrationOptions);

    // Act
    await addPasskeyCeremony(credentials, client, ORIGIN, true);

    // Assert
    should(order).eql(['/v1/passkeys/options', 'create', '/v1/passkeys']);
    should(bodies[1]).eql({ credentialId: 'AQID', clientDataJSON: 'BA', attestationObject: 'BQ' });
    should(bodies[1] as object).not.have.property('confirmation');
  });

  it('should stop at a dismissed confirmation: no creation, no registration', async () => {
    // Arrange
    const dismissed = Object.assign(new Error('dismissed'), { name: 'NotAllowedError' });
    const { order, client, credentials } = rig({ ...registrationOptions, confirm: confirmOptions }, async () => {
      throw dismissed;
    });

    // Act
    const failure = await addPasskeyCeremony(credentials, client, ORIGIN).catch((reason: unknown) => reason);

    // Assert
    should(failure).be.instanceOf(PasskeyCeremonyError);
    should(order).eql(['/v1/passkeys/options', 'get', '/v1/passkeys/failure']);
  });
});

describe('the sentence for a failed ceremony', () => {
  const describeAt = describeStepUpFailure(ORIGIN);

  it('should use the passkey sentence for a ceremony that ended without a credential', () => {
    for (const kind of ['no-passkey', 'cancelled', 'unsupported', 'insecure-origin'] as const) {
      should(describeAt(new PasskeyCeremonyError(kind))).equal(passkeySentence(kind, ORIGIN));
    }
  });

  it('should say there is no passkey for a daemon that says so', () => {
    should(describeAt(new FyHttpError('refused', 403, 'step_up_no_passkey'))).equal(
      passkeySentence('no-passkey', ORIGIN),
    );
  });

  it('should name this copy and the hosted address the machine does serve, and offer no setting that does not exist', () => {
    const sentence = describeStepUpFailure('https://elsewhere.example.test')(
      new FyHttpError('refused', 403, 'step_up_origin_not_allowed'),
    );
    should(sentence).containEql('https://elsewhere.example.test');
    should(sentence).containEql(HOSTED_APP_ORIGIN);
    should(sentence).not.containEql('corsOrigins');
  });

  it('should say a passkey answer that did not check out, without saying why', () => {
    should(describeAt(new FyHttpError('refused', 403, 'step_up_not_verified'))).equal(
      'That passkey confirmation did not check out. Try again.',
    );
  });

  it('should fall back to the message of any other Error', () => {
    should(describeAt(new Error('the network went away'))).equal('the network went away');
    should(describeAt(new FyHttpError('some other refusal', 500, 'something_else'))).equal('some other refusal');
  });

  it('should never print a raw non-Error value', () => {
    should(describeAt('raw string')).equal('The passkey confirmation did not finish. Try again.');
    should(describeAt(undefined)).equal('The passkey confirmation did not finish. Try again.');
  });
});

describe('the browser credential container', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  afterEach(() => {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'navigator');
    else Object.defineProperty(globalThis, 'navigator', original);
  });

  it('G106 should call navigator.credentials with its own receiver, for both create and get', async () => {
    // Arrange — a fake that records `this`, which a WebIDL method called unbound would refuse.
    const seen: { method: string; receiver: unknown; options: unknown }[] = [];
    const credentials = {
      create(this: unknown, options: unknown) {
        seen.push({ method: 'create', receiver: this, options });
        return Promise.resolve(null);
      },
      get(this: unknown, options: unknown) {
        seen.push({ method: 'get', receiver: this, options });
        return Promise.resolve(null);
      },
    };
    Object.defineProperty(globalThis, 'navigator', { value: { credentials }, configurable: true, writable: true });
    const port = browserCredentials();
    const createOptions = { publicKey: {} } as CredentialCreationOptions;
    const getOptions = { publicKey: {} } as CredentialRequestOptions;

    // Act
    await port.create(createOptions);
    await port.get(getOptions);

    // Assert
    should(seen.map(call => call.method)).eql(['create', 'get']);
    should(seen[0]?.receiver).equal(credentials);
    should(seen[1]?.receiver).equal(credentials);
    should(seen[0]?.options).equal(createOptions);
    should(seen[1]?.options).equal(getOptions);
  });
});

describe('running the presence ceremony', () => {
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  it('should add the FIRST passkey and then unlock with it, for a device that has none yet', async () => {
    // Arrange — inside the first-passkey window: no credential to assert with, registration open.
    const paths: string[] = [];
    let registered = false;
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        if (path === '/v1/passkeys') registered = true;
        // The machine refuses to unlock a copy of the app it holds no passkey for.
        if (path === '/v1/unlock/options' && !registered) throw new FyHttpError('refused', 403, 'step_up_no_passkey');
        const answers: Record<string, unknown> = {
          '/v1/unlock/options': {
            challenge: toBase64Url(new Uint8Array(32).fill(5)),
            rpId: 'ferretry.pages.dev',
            allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
            timeout: 60_000,
          },
          '/v1/passkeys/options': {
            challenge: toBase64Url(new Uint8Array(32).fill(9)),
            rp: { id: 'ferretry.pages.dev', name: 'Ferretry' },
            user: { id: toBase64Url(Uint8Array.of(1)), name: 'device-one', displayName: 'device-one' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            timeout: 60_000,
            excludeCredentials: [],
          },
          '/v1/passkeys': { id: toBase64Url(Uint8Array.of(0xaa, 0xbb)), createdAt: INSTANT, origin: ORIGIN },
          '/v1/unlock': { unlockedUntil: INSTANT },
        };
        return schema.parse(answers[path]);
      },
    };
    const credentials: CredentialsPort = {
      create: async () =>
        ({
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), attestationObject: buffer(1), getTransports: () => [] },
        }) as unknown as Credential,
      get: async () =>
        ({
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
        }) as unknown as Credential,
    };

    // Act
    await unlockCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon);

    // Assert — set up, then unlocked with the passkey it just made.
    should(paths).eql([
      '/v1/unlock/options',
      '/v1/passkeys/options',
      '/v1/passkeys',
      '/v1/unlock/options',
      '/v1/unlock',
    ]);
  });

  it('should pass any other refusal of the unlock options through untouched', async () => {
    const client: StepUpClient = {
      request: async () => {
        throw new FyHttpError('refused', 403, 'step_up_origin_not_allowed');
      },
    };
    const credentials: CredentialsPort = { create: async () => null, get: async () => null };
    await should(unlockCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon)).be.rejectedWith({
      code: 'step_up_origin_not_allowed',
    });
  });

  it('should send a closed window to the other remedies, in the no-passkey sentence', () => {
    should(describeStepUpFailure(ORIGIN)(new FyHttpError('access is paused', 0, 'plugin_paused'))).equal(
      NO_PASSKEY_ON_ANOTHER_BUILD,
    );
    should(describeStepUpFailure(ORIGIN)(new FyHttpError('refused', 403, 'step_up_registration_closed'))).equal(
      passkeySentence('no-passkey', ORIGIN),
    );
  });

  it('should offer the first passkey only while this device has none and its window is open', async () => {
    const offer = async (passkeys: unknown[], registration: string) =>
      await firstPasskeyOffer(async () => ({
        request: async <T>(_path: string, schema: z.ZodType<T>): Promise<T> => schema.parse({ passkeys, registration }),
      }))(daemon);
    const held = [{ id: 'aabb', createdAt: INSTANT, origin: ORIGIN }];

    should(await offer([], 'first-window')).be.true();
    should(await offer([], 'reopened')).be.true();
    should(await offer([], 'closed')).be.false();
    should(await offer(held, 'confirm-existing')).be.false();
  });

  it('U-P should offer the owner command only while this device has no passkey AND no window, naming the device', async () => {
    const offer = async (passkeys: unknown[], registration: string, deviceName?: string) =>
      await ownerCommandOffer(async () => ({
        request: async <T>(_path: string, schema: z.ZodType<T>): Promise<T> =>
          schema.parse({ passkeys, registration, ...(deviceName === undefined ? {} : { deviceName }) }),
      }))(daemon);
    const held = [{ id: 'aabb', createdAt: INSTANT, origin: ORIGIN }];

    should(await offer([], 'closed', 'Office Browser')).equal("fy passkey window 'Office Browser'");
    // An older machine sends no name: the device's id stands in, which `fy` accepts too.
    should(await offer([], 'closed')).equal('fy passkey window device-one');
    should(await offer([], 'first-window', 'Office Browser')).be.undefined();
    should(await offer([], 'reopened', 'Office Browser')).be.undefined();
    should(await offer(held, 'confirm-existing', 'Office Browser')).be.undefined();
  });

  it('U-P should print the client program the machine says it runs (fy5 on a preview), never a bare fy', async () => {
    const offer = async (clientName?: string) =>
      await ownerCommandOffer(async () => ({
        request: async <T>(_path: string, schema: z.ZodType<T>): Promise<T> =>
          schema.parse({
            passkeys: [],
            registration: 'closed',
            deviceName: 'Office Browser',
            ...(clientName === undefined ? {} : { clientName }),
          }),
      }))(daemon);

    should(await offer('fy5')).equal("fy5 passkey window 'Office Browser'");
    should(await offer()).equal("fy passkey window 'Office Browser'");
  });

  it('U-P should answer a closed window with the command already on screen, and keep the old sentence when none is', () => {
    const describe = describeStepUpFailure(ORIGIN);
    const closed = new FyHttpError('closed', 403, 'step_up_registration_closed');

    should(describe(closed, { ownerCommand: "fy passkey window 'Phone'" })).equal(
      "No passkey window is open for this device yet. Run `fy passkey window 'Phone'` on the machine, then try again.",
    );
    should(describe(closed)).equal(passkeySentence('no-passkey', ORIGIN));
    // A different failure is never rewritten by the hint.
    should(describe(new FyHttpError('x', 401, 'step_up_not_verified'), { ownerCommand: 'fy passkey window x' })).equal(
      'That passkey confirmation did not check out. Try again.',
    );
  });

  it('should use the presence routes, never the step-up ones', async () => {
    // Arrange
    const paths: string[] = [];
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        return schema.parse(
          path === '/v1/unlock/options'
            ? {
                challenge: toBase64Url(new Uint8Array(32).fill(5)),
                rpId: 'ferretry.pages.dev',
                allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
                timeout: 60_000,
              }
            : { unlockedUntil: INSTANT },
        );
      },
    };
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () =>
        ({
          type: 'public-key',
          rawId: buffer(0xaa, 0xbb),
          response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
        }) as unknown as Credential,
    };

    // Act
    await unlockCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon);

    // Assert
    should(paths).eql(['/v1/unlock/options', '/v1/unlock']);
  });
});

describe('running the step-up ceremony for a device with no passkey', () => {
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  const credentials: CredentialsPort = {
    create: async () =>
      ({
        type: 'public-key',
        rawId: buffer(0xaa, 0xbb),
        response: { clientDataJSON: buffer(0x7b, 0x7d), attestationObject: buffer(1), getTransports: () => [] },
      }) as unknown as Credential,
    get: async () =>
      ({
        type: 'public-key',
        rawId: buffer(0xaa, 0xbb),
        response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
      }) as unknown as Credential,
  };
  const answers: Record<string, unknown> = {
    '/v1/step-up/options': {
      challenge: toBase64Url(new Uint8Array(32).fill(5)),
      rpId: 'ferretry.pages.dev',
      allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
      timeout: 60_000,
    },
    '/v1/passkeys/options': {
      challenge: toBase64Url(new Uint8Array(32).fill(9)),
      rp: { id: 'ferretry.pages.dev', name: 'Ferretry' },
      user: { id: toBase64Url(Uint8Array.of(1)), name: 'device-one', displayName: 'device-one' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout: 60_000,
      excludeCredentials: [],
    },
    '/v1/passkeys': { id: toBase64Url(Uint8Array.of(0xaa, 0xbb)), createdAt: INSTANT, origin: ORIGIN },
    '/v1/step-up': { expiresAt: INSTANT },
  };

  it('(a) should add the first passkey in place, then confirm with it, inside an open window', async () => {
    const paths: string[] = [];
    let registered = false;
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        if (path === '/v1/passkeys') registered = true;
        if (path === '/v1/step-up/options' && !registered) throw new FyHttpError('refused', 403, 'step_up_no_passkey');
        return schema.parse(answers[path]);
      },
    };

    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon);

    should(paths).eql([
      '/v1/step-up/options',
      '/v1/passkeys/options',
      '/v1/passkeys',
      '/v1/step-up/options',
      '/v1/step-up',
    ]);
  });

  it('(a) should never weaken the gate: a closed window refuses the registration and the confirm never happens', async () => {
    const paths: string[] = [];
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        if (path === '/v1/step-up/options') throw new FyHttpError('refused', 403, 'step_up_no_passkey');
        if (path === '/v1/passkeys/options') throw new FyHttpError('closed', 403, 'step_up_registration_closed');
        return schema.parse(answers[path]);
      },
    };

    await should(stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon)).be.rejectedWith({
      code: 'step_up_registration_closed',
    });
    should(paths).eql(['/v1/step-up/options', '/v1/passkeys/options']);
  });

  it('(c) should confirm straight away, registering nothing, when the device holds a passkey', async () => {
    const paths: string[] = [];
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        return schema.parse(answers[path]);
      },
    };

    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(daemon);

    should(paths).eql(['/v1/step-up/options', '/v1/step-up']);
  });
});

describe('a ceremony whose last asker left', () => {
  const hadPublicKeyCredential = 'PublicKeyCredential' in globalThis;
  beforeEach(() => {
    Object.defineProperty(globalThis, 'PublicKeyCredential', { value: class {}, configurable: true, writable: true });
  });
  afterEach(() => {
    if (!hadPublicKeyCredential) Reflect.deleteProperty(globalThis, 'PublicKeyCredential');
  });

  const answers: Record<string, unknown> = {
    '/v1/step-up/options': {
      challenge: toBase64Url(new Uint8Array(32).fill(5)),
      rpId: 'ferretry.pages.dev',
      allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
      timeout: 60_000,
    },
    '/v1/passkeys/options': {
      challenge: toBase64Url(new Uint8Array(32).fill(9)),
      rp: { id: 'ferretry.pages.dev', name: 'Ferretry' },
      user: { id: toBase64Url(Uint8Array.of(1)), name: 'device-one', displayName: 'device-one' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout: 60_000,
      excludeCredentials: [],
    },
    '/v1/passkeys': { id: toBase64Url(Uint8Array.of(0xaa, 0xbb)), createdAt: INSTANT, origin: ORIGIN },
    '/v1/step-up': { expiresAt: INSTANT },
  };
  const assertion = {
    type: 'public-key',
    rawId: buffer(0xaa, 0xbb),
    response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
  } as unknown as Credential;
  const created = {
    type: 'public-key',
    rawId: buffer(0xaa, 0xbb),
    response: { clientDataJSON: buffer(0x7b, 0x7d), attestationObject: buffer(1), getTransports: () => [] },
  } as unknown as Credential;

  /** A machine that answers as told and lists every path asked; `refuseOptionsUntilRegistered` is a device with no passkey. */
  const machine = (refuseOptionsUntilRegistered = false) => {
    const paths: string[] = [];
    let registered = false;
    const client: StepUpClient = {
      request: async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
        paths.push(path);
        if (path === '/v1/passkeys') registered = true;
        if (refuseOptionsUntilRegistered && path === '/v1/step-up/options' && !registered)
          throw new FyHttpError('refused', 403, 'step_up_no_passkey');
        return schema.parse(answers[path]);
      },
    };
    return { paths, client };
  };

  it('should hand the browser the signal, so its own sheet ends when the last asker leaves', async () => {
    // Arrange
    const { client } = machine();
    const seen: (AbortSignal | undefined)[] = [];
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async options => {
        seen.push(options.signal ?? undefined);
        return assertion;
      },
    };
    const leaving = new AbortController();

    // Act
    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    );

    // Assert
    should(seen).eql([leaving.signal]);
  });

  it('should NOT post the assertion when the yes arrives in the very moment the last asker left', async () => {
    // Arrange — the browser gives its yes although the signal has aborted while the sheet was open.
    const { paths, client } = machine();
    const leaving = new AbortController();
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () => {
        leaving.abort();
        return assertion;
      },
    };

    // Act
    const failure = await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    ).catch((reason: unknown) => reason);

    // Assert — options were read, the sheet ran, and the assertion went nowhere.
    should(failure).be.instanceOf(DOMException);
    should(paths).eql(['/v1/step-up/options']);
  });

  it('should show no passkey sheet at all for a caller that left before the ceremony began', async () => {
    // Arrange
    const { paths, client } = machine();
    let sheets = 0;
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () => {
        sheets += 1;
        return assertion;
      },
    };
    const leaving = new AbortController();
    leaving.abort();

    // Act
    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    ).catch(() => undefined);

    // Assert
    should(sheets).equal(0);
    should(paths).eql([]);
  });

  it('should report no browser failure for a sheet that ended because its asker left', async () => {
    // Arrange
    const { paths, client } = machine();
    const leaving = new AbortController();
    const credentials: CredentialsPort = {
      create: async () => null,
      get: async () => {
        leaving.abort();
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
    };

    // Act
    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    ).catch(() => undefined);

    // Assert — a person who walked away is no failure of the browser's to tell the machine about.
    should(paths).eql(['/v1/step-up/options']);
  });

  it('first passkey: a creation sheet that ends with its asker registers nothing and confirms nothing', async () => {
    // Arrange
    const { paths, client } = machine(true);
    const leaving = new AbortController();
    const credentials: CredentialsPort = {
      create: async () => {
        leaving.abort();
        throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      },
      get: async () => assertion,
    };

    // Act
    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    ).catch(() => undefined);

    // Assert — no passkey made at the browser, none known to the machine, no confirmation.
    should(paths).eql(['/v1/step-up/options', '/v1/passkeys/options']);
  });

  it('first passkey: a passkey the browser ALREADY made is registered with the machine, and nothing is confirmed with it', async () => {
    // Arrange — the browser hands over the new passkey in the very moment the asker left.
    const { paths, client } = machine(true);
    const leaving = new AbortController();
    const credentials: CredentialsPort = {
      create: async () => {
        leaving.abort();
        return created;
      },
      get: async () => assertion,
    };

    // Act
    await stepUpCeremony({ client: async () => client, credentials, origin: ORIGIN })(
      daemon,
      undefined,
      undefined,
      leaving.signal,
    ).catch(() => undefined);

    // Assert — the machine learns of the passkey the browser holds (never one it does not know); the options are read once more and
    // that is where it stops: no sheet, and no step-up is made with the new passkey.
    should(paths).eql(['/v1/step-up/options', '/v1/passkeys/options', '/v1/passkeys', '/v1/step-up/options']);
  });
});
