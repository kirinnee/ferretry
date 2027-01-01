/**
 * The browser's passkey ceremony client, driven through a fake `navigator.credentials` that returns
 * objects shaped like a `PublicKeyCredential` (ArrayBuffer `rawId` and response fields).
 */

import { describe, it } from 'bun:test';
import { runInNewContext } from 'node:vm';
import should from 'should';
import {
  type AssertionOptionsWire,
  assertPasskey,
  type CredentialsPort,
  createPasskey,
  PasskeyCeremonyError,
  passkeySentence,
  type RegistrationOptionsWire,
} from '../../../src/passkey/ceremony.ts';
import { toBase64Url } from '../../../src/session/session-transport.ts';

const ORIGIN = 'https://ferretry.pages.dev';
const buffer = (...values: number[]) => Uint8Array.from(values).buffer as ArrayBuffer;
const bytes = (value: BufferSource | undefined) => Array.from(new Uint8Array(value as ArrayBuffer));

const registrationOptions: RegistrationOptionsWire = {
  challenge: toBase64Url(Uint8Array.of(1, 2, 3, 4)),
  rp: { id: 'ferretry.pages.dev', name: 'Ferretry' },
  user: { id: toBase64Url(Uint8Array.of(9, 9)), name: 'phone', displayName: 'Phone' },
  pubKeyCredParams: [
    { type: 'public-key', alg: -7 },
    { type: 'public-key', alg: -8 },
    { type: 'public-key', alg: -257 },
  ],
};

const assertionOptions: AssertionOptionsWire = {
  challenge: toBase64Url(new Uint8Array(32).fill(5)),
  rpId: 'ferretry.pages.dev',
  allowCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(0xaa, 0xbb)) }],
};

interface Recorded {
  created: CredentialCreationOptions[];
  got: CredentialRequestOptions[];
}

function port(answer: () => Promise<unknown>): CredentialsPort & Recorded {
  const recorded: Recorded = { created: [], got: [] };
  return {
    ...recorded,
    create: async options => {
      recorded.created.push(options);
      return (await answer()) as Credential | null;
    },
    get: async options => {
      recorded.got.push(options);
      return (await answer()) as Credential | null;
    },
  };
}

const attestation = () =>
  Promise.resolve({
    type: 'public-key',
    rawId: buffer(0xaa, 0xbb),
    response: { clientDataJSON: buffer(0x7b, 0x7d), attestationObject: buffer(0xa0) },
  });

const signedAssertion = () =>
  Promise.resolve({
    type: 'public-key',
    rawId: buffer(0xaa, 0xbb),
    response: { clientDataJSON: buffer(0x7b, 0x7d), authenticatorData: buffer(1, 2, 3), signature: buffer(4, 5) },
  });

async function kindOf(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
  } catch (error) {
    if (error instanceof PasskeyCeremonyError) return error.kind;
    throw error;
  }
  throw new Error('the ceremony unexpectedly succeeded');
}

describe('createPasskey', () => {
  it('should ask for a user-verified, discoverable-if-possible passkey with no attestation', async () => {
    // Arrange
    const credentials = port(attestation);

    // Act
    const wire = await createPasskey(
      credentials,
      {
        ...registrationOptions,
        timeout: 60000,
        excludeCredentials: [{ type: 'public-key', id: toBase64Url(Uint8Array.of(7)) }],
      },
      true,
    );

    // Assert
    should(wire).deepEqual({
      credentialId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
      clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
      attestationObject: toBase64Url(Uint8Array.of(0xa0)),
    });
    const publicKey = credentials.created[0]?.publicKey;
    should(bytes(publicKey?.challenge)).deepEqual([1, 2, 3, 4]);
    should(bytes(publicKey?.user.id)).deepEqual([9, 9]);
    should(publicKey?.rp).deepEqual({ id: 'ferretry.pages.dev', name: 'Ferretry' });
    should(publicKey?.user.name).equal('phone');
    should(publicKey?.pubKeyCredParams.map(parameter => parameter.alg)).deepEqual([-7, -8, -257]);
    should(publicKey?.authenticatorSelection).deepEqual({ residentKey: 'preferred', userVerification: 'required' });
    should(publicKey?.attestation).equal('none');
    should(publicKey?.timeout).equal(60000);
    should(bytes(publicKey?.excludeCredentials?.[0]?.id)).deepEqual([7]);
  });

  it('should send no timeout and an empty exclusion list when the daemon names neither', async () => {
    // Arrange
    const credentials = port(attestation);

    // Act
    await createPasskey(credentials, registrationOptions, true);

    // Assert
    const publicKey = credentials.created[0]?.publicKey;
    should(publicKey).not.have.property('timeout');
    should(publicKey?.excludeCredentials).deepEqual([]);
  });

  it('should refuse as unsupported without calling the browser when PublicKeyCredential is missing', async () => {
    // Arrange
    const credentials = port(attestation);

    // Act / Assert — the default reads the real global, which this runtime does not have.
    should(await kindOf(createPasskey(credentials, registrationOptions))).equal('unsupported');
    should(credentials.created).have.length(0);
  });

  it('should read a passkey manager’s look-alike credential through its toJSON(), as 1Password returns it', async () => {
    // 1Password resolves create() with a plain object that only mimics a PublicKeyCredential: its response holds no
    // byte fields and the bytes are reached through toJSON() (base64url). Before, this was refused AFTER the manager
    // saved the passkey, so no registration ever reached the machine.
    const lookAlike = {
      id: 'qrs',
      type: 'public-key',
      rawId: buffer(9, 9, 9),
      response: {},
      toJSON: () => ({
        id: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
        rawId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
        type: 'public-key',
        response: {
          clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
          attestationObject: toBase64Url(Uint8Array.of(0xa0)),
        },
      }),
    };
    const wire = await createPasskey(
      port(() => Promise.resolve(lookAlike)),
      registrationOptions,
      true,
    );
    // Every field from ONE reading (the JSON), never the object's own rawId beside the JSON's response.
    should(wire).deepEqual({
      credentialId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
      clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
      attestationObject: toBase64Url(Uint8Array.of(0xa0)),
    });
  });

  it('should read byte fields given as typed arrays, or as ArrayBuffers from another realm', async () => {
    // An ArrayBuffer made in another realm: not `instanceof` this one's, as a wrapper's frame can hand back.
    const foreign = (...values: number[]): unknown =>
      runInNewContext(`new Uint8Array(${JSON.stringify(values)}).buffer`) as unknown;
    should(foreign(0xa0) instanceof ArrayBuffer).be.false();
    const wire = await createPasskey(
      port(() =>
        Promise.resolve({
          rawId: Uint8Array.of(0xaa, 0xbb),
          response: { clientDataJSON: new DataView(buffer(0x7b, 0x7d)), attestationObject: foreign(0xa0) },
        }),
      ),
      registrationOptions,
      true,
    );
    should(wire.credentialId).equal(toBase64Url(Uint8Array.of(0xaa, 0xbb)));
    should(wire.clientDataJSON).equal(toBase64Url(Uint8Array.of(0x7b, 0x7d)));
    should(wire.attestationObject).equal(toBase64Url(Uint8Array.of(0xa0)));
  });

  it('should send only the base64url of bytes it decoded itself: a JSON field that is not base64url is refused', async () => {
    const shape = {
      rawId: buffer(1),
      response: {},
      toJSON: () => ({ rawId: 'AQ', response: { clientDataJSON: 'not base64url!', attestationObject: 'oA' } }),
    };
    should(
      await kindOf(
        createPasskey(
          port(() => Promise.resolve(shape)),
          registrationOptions,
          true,
        ),
      ),
    ).equal('unreadable');
  });

  it('should treat a toJSON() that throws (a wrapper’s "Illegal invocation") as nothing to read', async () => {
    const shape = {
      rawId: buffer(1),
      response: {},
      toJSON: () => {
        throw new TypeError('Illegal invocation');
      },
    };
    should(
      await kindOf(
        createPasskey(
          port(() => Promise.resolve(shape)),
          registrationOptions,
          true,
        ),
      ),
    ).equal('unreadable');
  });

  it('should refuse a result that is not shaped like a registration credential', async () => {
    const shapes: unknown[] = [
      { rawId: 'aabb', response: {} },
      { rawId: buffer(1), response: null },
      { rawId: buffer(1), response: { clientDataJSON: buffer(1) } },
      { rawId: buffer(1), response: { clientDataJSON: 'x', attestationObject: buffer(1) } },
    ];
    for (const shape of shapes) {
      should(
        await kindOf(
          createPasskey(
            port(() => Promise.resolve(shape)),
            registrationOptions,
            true,
          ),
        ),
      ).equal('unreadable');
    }
  });
});

describe('assertPasskey', () => {
  it('should ask for user verification against exactly the credentials the daemon allows', async () => {
    // Arrange
    const credentials = port(signedAssertion);

    // Act
    const wire = await assertPasskey(credentials, { ...assertionOptions, timeout: 30000 }, true);

    // Assert
    should(wire).deepEqual({
      credentialId: toBase64Url(Uint8Array.of(0xaa, 0xbb)),
      clientDataJSON: toBase64Url(Uint8Array.of(0x7b, 0x7d)),
      authenticatorData: toBase64Url(Uint8Array.of(1, 2, 3)),
      signature: toBase64Url(Uint8Array.of(4, 5)),
    });
    const publicKey = credentials.got[0]?.publicKey;
    should(bytes(publicKey?.challenge)).deepEqual(Array.from({ length: 32 }, () => 5));
    should(publicKey?.rpId).equal('ferretry.pages.dev');
    should(publicKey?.userVerification).equal('required');
    should(publicKey?.timeout).equal(30000);
    should(publicKey?.allowCredentials?.map(credential => [credential.type, bytes(credential.id)])).deepEqual([
      ['public-key', [0xaa, 0xbb]],
    ]);
  });

  it('should sign a challenge of 32 bytes and no other, and refuse before the browser is asked', async () => {
    for (const challenge of [
      new Uint8Array(31),
      new Uint8Array(33),
      new Uint8Array(0),
      Uint8Array.from([...new TextEncoder().encode('ferretry-worker-yes:1:'), ...new Uint8Array(32)]),
    ]) {
      const credentials = port(signedAssertion);
      const refused = await assertPasskey(
        credentials,
        { ...assertionOptions, challenge: toBase64Url(challenge) },
        true,
      ).catch((reason: unknown) => reason);
      should(refused).be.instanceof(TypeError);
      should((refused as Error).message).equal('The machine sent passkey options this app cannot read.');
      should(credentials.got).have.length(0);
    }
  });

  it('should omit the timeout when the daemon names none', async () => {
    const credentials = port(signedAssertion);
    await assertPasskey(credentials, assertionOptions, true);
    should(credentials.got[0]?.publicKey).not.have.property('timeout');
  });

  it('should say there is no passkey BEFORE asking the browser when the daemon allows none', async () => {
    // Arrange
    const credentials = port(signedAssertion);

    // Act / Assert — even in a browser without passkeys, the missing passkey is the truer answer.
    should(await kindOf(assertPasskey(credentials, { ...assertionOptions, allowCredentials: [] }, true))).equal(
      'no-passkey',
    );
    should(await kindOf(assertPasskey(credentials, { ...assertionOptions, allowCredentials: [] }))).equal('no-passkey');
    should(credentials.got).have.length(0);
  });

  it('should refuse as unsupported without calling the browser when PublicKeyCredential is missing', async () => {
    const credentials = port(signedAssertion);
    should(await kindOf(assertPasskey(credentials, assertionOptions))).equal('unsupported');
    should(credentials.got).have.length(0);
  });

  it('should refuse a result that is not shaped like an assertion credential', async () => {
    const shapes: unknown[] = [
      { rawId: buffer(1), response: { clientDataJSON: buffer(1), authenticatorData: buffer(1) } },
      { rawId: buffer(1), response: { clientDataJSON: buffer(1), signature: buffer(1) } },
      { rawId: buffer(1), response: { authenticatorData: buffer(1), signature: buffer(1) } },
      { response: { clientDataJSON: buffer(1), authenticatorData: buffer(1), signature: buffer(1) } },
    ];
    for (const shape of shapes) {
      should(
        await kindOf(
          assertPasskey(
            port(() => Promise.resolve(shape)),
            assertionOptions,
            true,
          ),
        ),
      ).equal('unreadable');
    }
  });
});

describe('the ceremony’s failures', () => {
  const failing = (error: unknown) => port(() => Promise.reject(error));

  it('should map each browser refusal to its kind, for both ceremonies', async () => {
    // Arrange
    const cases: [unknown, string][] = [
      [new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'), 'cancelled'],
      [new DOMException('aborted', 'AbortError'), 'cancelled'],
      [
        new DOMException('The relying party ID is not a registrable domain suffix.', 'SecurityError'),
        'insecure-origin',
      ],
      [new DOMException('Unsupported', 'NotSupportedError'), 'unsupported'],
    ];

    // Act / Assert
    for (const [error, kind] of cases) {
      should(await kindOf(createPasskey(failing(error), registrationOptions, true))).equal(kind);
      should(await kindOf(assertPasskey(failing(error), assertionOptions, true))).equal(kind);
    }
  });

  it('should treat a null credential as a dismissal', async () => {
    should(
      await kindOf(
        assertPasskey(
          port(() => Promise.resolve(null)),
          assertionOptions,
          true,
        ),
      ),
    ).equal('cancelled');
  });

  it('should keep what the browser said — its error name and message — on every mapped refusal', async () => {
    // Arrange: a browser that never showed a prompt (a managed profile, an automation authenticator) throws exactly this.
    const refused = new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');

    // Act
    const created = await createPasskey(failing(refused), registrationOptions, true).catch((caught: unknown) => caught);
    const asserted = await assertPasskey(failing(refused), assertionOptions, true).catch((caught: unknown) => caught);

    // Assert
    for (const error of [created, asserted]) {
      should(error).be.instanceOf(PasskeyCeremonyError);
      should((error as PasskeyCeremonyError).kind).equal('cancelled');
      should((error as PasskeyCeremonyError).browser).eql({
        name: 'NotAllowedError',
        message: 'The operation either timed out or was not allowed.',
      });
    }
  });

  it('should turn any other browser error into a failure that keeps its name and message', async () => {
    // Arrange
    const invalidState = new DOMException('already registered', 'InvalidStateError');

    // Act
    const error = await createPasskey(failing(invalidState), registrationOptions, true).catch(
      (caught: unknown) => caught,
    );

    // Assert
    should(error).be.instanceOf(PasskeyCeremonyError);
    should((error as PasskeyCeremonyError).kind).equal('failed');
    should((error as PasskeyCeremonyError).browser).eql({ name: 'InvalidStateError', message: 'already registered' });
  });

  it('should let a throw that is not a browser error through unchanged', async () => {
    // Arrange
    const thrown = 'a string';
    const own = new Error('boom');

    // Act / Assert
    await should(createPasskey(failing(own), registrationOptions, true)).be.rejectedWith(own);
    should(await assertPasskey(failing(thrown), assertionOptions, true).catch((caught: unknown) => caught)).equal(
      thrown,
    );
  });

  it('should refuse options it cannot decode without repeating the value', async () => {
    // Arrange
    const challenge = 'not base64url!';

    // Act
    const error = await createPasskey(port(attestation), { ...registrationOptions, challenge }, true).catch(
      (caught: unknown) => caught,
    );

    // Assert
    should(error).be.instanceOf(TypeError);
    should((error as Error).message.includes(challenge)).be.false();
  });

  it('should carry a message that names the kind only; what the browser said rides apart', () => {
    const error = new PasskeyCeremonyError('cancelled');
    should(error.name).equal('PasskeyCeremonyError');
    should(error.message).not.match(/NotAllowedError/);
  });
});

describe('passkeySentence of a cancelled check', () => {
  const REFUSED = { name: 'NotAllowedError', message: 'The operation either timed out or was not allowed.' };
  const FIRST = 'The passkey check did not finish. Try again, or add a passkey from a device that already has access.';

  it('should start with one short sentence that names no address, and end with what the browser said, word for word', () => {
    const said = passkeySentence('cancelled', ORIGIN, REFUSED);

    should(said).equal(
      `${FIRST} The browser said: NotAllowedError: The operation either timed out or was not allowed.`,
    );
    should(said).not.containEql(ORIGIN);
  });

  it('should be the short sentence alone when the browser threw nothing (a null result)', () => {
    should(passkeySentence('cancelled', ORIGIN)).equal(FIRST);
  });

  it('should write what the browser said to the console once, and only for a cancelled check', async () => {
    const warned: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      const failing = (error: unknown) => port(() => Promise.reject(error));
      await createPasskey(failing(new DOMException(REFUSED.message, REFUSED.name)), registrationOptions, true).catch(
        () => undefined,
      );
      should(warned).have.length(1);
      should(String(warned[0]?.[0])).containEql('NotAllowedError: The operation either timed out or was not allowed.');
      // The words of a failure that is not a cancellation stay on the page, and the console hears nothing.
      await createPasskey(
        failing(new DOMException('already registered', 'InvalidStateError')),
        registrationOptions,
        true,
      ).catch(() => undefined);
      should(warned).have.length(1);
    } finally {
      console.warn = warn;
    }
  });
});

describe('passkeySentence', () => {
  it('should write every kind as plain sentences naming the origin, never a DOMException name', () => {
    for (const kind of ['no-passkey', 'cancelled', 'unsupported', 'insecure-origin', 'failed', 'unreadable'] as const) {
      const sentence = passkeySentence(kind, ORIGIN);
      // A cancelled check is short on a phone and names no address: nothing in it depends on one.
      if (kind !== 'cancelled') should(sentence).containEql(ORIGIN);
      // The one command a person must run (`fy passkey window <this device>`) is the only code in any of them.
      should(sentence.replace('`fy passkey window <this device>`', '')).not.match(/Error|`|<|\*/);
      should(sentence.endsWith('.')).be.true();
    }
  });

  it('should end the sentence with the browser’s own name and message, word for word, when it threw', () => {
    should(passkeySentence('failed', ORIGIN, { name: 'InvalidStateError', message: 'already registered' })).equal(
      `The browser stopped the passkey at ${ORIGIN} before it finished. The browser said: InvalidStateError: already registered.`,
    );
    should(passkeySentence('unsupported', ORIGIN, { name: 'NotSupportedError', message: '' })).endWith(
      ' The browser said: NotSupportedError.',
    );
  });
});
