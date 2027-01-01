import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readYesKey, yesKeyMark } from '@ferretry/plugin-remotes/contract';
import { makeYesPasskey } from '../../../app/lib/make-passkey.ts';
import { browserThatMakes, NEW_ID } from '../../support/new-passkey.ts';
import { fakePasskeys } from '../../support/passkeys.ts';

/** The passkey for worker computers, made on this device: what the browser is asked for, and the word the person carries to the worker. */
const had = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
beforeAll(() => Object.assign(globalThis, { PublicKeyCredential: class {} }));
afterAll(() => Object.assign(globalThis, { PublicKeyCredential: had }));

describe('making it', () => {
  test('the word for the worker holds just the public half the browser made, and the one address it signs at', async () => {
    const { ports, spki } = await browserThatMakes();
    const { text, mark } = await makeYesPasskey(ports);
    const key = { algorithm: -7, spki, origin: 'https://app.example' } as const;
    expect(readYesKey(text)).toEqual(key);
    expect(mark).toBe(await yesKeyMark(key));
    expect(mark).toMatch(/^([0-9A-F]{4} ){3}[0-9A-F]{4}$/u);
  });

  test('the browser is asked for a passkey that can be told from the one that unlocks, over a challenge of its own', async () => {
    const { ports, asked } = await browserThatMakes();
    await makeYesPasskey(ports);
    expect(asked).toHaveLength(1);
    const [options] = asked;
    expect(options).toMatchObject({
      rp: { id: 'app.example', name: 'Ferretry' },
      user: { name: 'Ferretry, worker computers', displayName: 'Ferretry, worker computers' },
      authenticatorSelection: { userVerification: 'required' },
    });
    // The kinds of key a worker can check, and no other.
    expect(options?.pubKeyCredParams.map(({ alg }) => alg)).toEqual([-7, -8, -257]);
    const bytes = (source: BufferSource | undefined) => [...new Uint8Array(source as ArrayBuffer)];
    expect(bytes(options?.challenge)).toEqual(Array(32).fill(1));
    expect(bytes(options?.user.id)).toEqual(Array(32).fill(2));
  });

  test('this device remembers it with its word, so the next prompt offers it and the word can be read again', async () => {
    const { ports, kept } = await browserThatMakes();
    const word = await makeYesPasskey(ports);
    const id = Buffer.from(NEW_ID).toString('base64url');
    expect(kept()).toEqual({ id, key: word });
    // The id stays on the page: the word that is carried away does not hold it.
    expect(Buffer.from(word.text.slice('fyk1_'.length), 'base64url').toString()).not.toContain(id);
  });
});

describe('a passkey that came to nothing', () => {
  test.each([
    ['that was made at another address', { signsAt: 'https://other.example' }],
    ['of a kind the app does not read', { format: 'tpm' }],
  ])('one %s is not used: a sentence, no word, and nothing is remembered', async (_, wrong) => {
    const { ports, kept } = await browserThatMakes(wrong);
    await expect(makeYesPasskey(ports)).rejects.toThrow(
      'This browser made a passkey the app cannot read, so it is not used. Try another browser or phone.',
    );
    expect(kept()).toBeUndefined();
  });

  test('the prompt closed: the error says so, and the one this device had stays', async () => {
    const before = { id: 'b25l', key: { text: 'fyk1_word', mark: '8F2C 11D0 A94E 77B3' } };
    const { ports, kept } = fakePasskeys({ kept: before });
    await expect(makeYesPasskey(ports)).rejects.toMatchObject({ name: 'PasskeyCeremonyError', kind: 'cancelled' });
    expect(kept()).toEqual(before);
  });
});
