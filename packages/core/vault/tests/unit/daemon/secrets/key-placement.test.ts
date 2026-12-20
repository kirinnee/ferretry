import { describe, expect, test } from 'bun:test';
import { KeyPlacement, type PlacedFile } from '../../../../daemon/lib/secrets/key-placement.ts';
import type { KeyLocation, VaultKeySource } from '../../../../daemon/lib/secrets/key-source.ts';
import { SecretStoreError } from '../../../../daemon/lib/secrets/types.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER = Buffer.alloc(32, 9).toString('base64');

/** The state folder's files in memory. */
function folder(initial: Partial<Record<PlacedFile, string>> = {}) {
  const text = new Map<PlacedFile, string>(Object.entries(initial) as [PlacedFile, string][]);
  return {
    text,
    files: {
      readText: async (file: PlacedFile) => text.get(file),
      writeText: async (_file: 'key', value: string) => {
        text.set('key', value);
      },
    },
  };
}

/** A keychain in memory; `keep` makes a write keep something else (a lying keychain). */
function keychain(location: KeyLocation = 'secret-service') {
  const state = { value: undefined as string | undefined, locked: false, keep: undefined as string | undefined };
  const source: VaultKeySource = {
    location,
    describe: () => 'the test keychain',
    read: async () => {
      if (state.locked)
        throw new SecretStoreError(
          'unreadable',
          "can't open: the key is in the test keychain and it did not answer (locked)",
        );
      return state.value;
    },
    write: async text => {
      state.value = state.keep ?? text.trim();
    },
  };
  return { state, source };
}

const placement = (files: ReturnType<typeof folder>, source?: VaultKeySource) =>
  new KeyPlacement({
    files: files.files,
    keychain: async () =>
      source === undefined ? { kind: 'absent', reason: 'no service' } : { kind: 'usable', source },
  });

describe('a new store’s key is born where the machine keeps keys', () => {
  test('born in the keychain when there is one: nothing in the key file', async () => {
    const files = folder();
    const k = keychain();
    const value = placement(files, k.source);
    expect(await value.readKey()).toBeUndefined();

    await value.writeKey(`${KEY}\n`);

    expect(k.state.value).toBe(KEY);
    expect(files.text.has('key')).toBe(false);
    expect(await value.readKey()).toBe(`${KEY}\n`);
    expect((await value.report()).location).toBe('secret-service');
  });

  test('born in the file when there is no keychain, and `fy doctor` says so', async () => {
    const files = folder();
    const value = placement(files);

    await value.writeKey(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    const report = await value.report();
    expect(report.location).toBe('file');
    expect(report.protects).toBe('key: file beside the store — protects against a stray copy of the store file only');
  });

  test('a key already in the file stays there when a keychain appears: nothing is moved or converted', async () => {
    const files = folder({ key: `${KEY}\n`, vault: '{}' });
    const k = keychain();
    const value = placement(files, k.source);

    expect(await value.readKey()).toBe(`${KEY}\n`);

    expect(k.state.value).toBeUndefined();
    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect((await value.report()).location).toBe('file');
  });

  test.each([
    [
      'one that already holds a key this daemon did not write',
      (s: ReturnType<typeof keychain>) => (s.state.value = OTHER),
    ],
    ['one that keeps something else', (s: ReturnType<typeof keychain>) => (s.state.keep = OTHER)],
    ['one that cannot be asked', (s: ReturnType<typeof keychain>) => (s.state.locked = true)],
  ])('a keychain %s refuses the birth: no silent fallback to the file', async (_name, break_) => {
    const files = folder();
    const k = keychain();
    break_(k);

    await expect(placement(files, k.source).writeKey(`${KEY}\n`)).rejects.toThrow("can't open");

    expect(files.text.has('key')).toBe(false);
    if (k.state.value === OTHER) expect(k.state.value).toBe(OTHER);
  });
});

describe('a store whose key is not where it was put fails closed', () => {
  test('the vault is there and the key is in neither place: a plain sentence, no new key', async () => {
    const files = folder({ vault: '{}' });
    const value = placement(files, keychain().source);

    await expect(value.readKey()).rejects.toThrow('Move the state folder aside and set this machine up again');
    await expect(value.report()).rejects.toThrow('set this machine up again');
    expect(files.text.has('key')).toBe(false);
  });

  test('the same with no keychain on the machine', async () => {
    await expect(placement(folder({ vault: '{}' })).readKey()).rejects.toThrow('set this machine up again');
  });

  test('a keychain that does not answer is "can\'t open", never "no key"', async () => {
    const k = keychain();
    k.state.locked = true;
    await expect(placement(folder({ vault: '{}' }), k.source).readKey()).rejects.toThrow("can't open");
  });

  test('no error ever carries the key', async () => {
    const k = keychain();
    k.state.value = OTHER;
    const failure = await placement(folder(), k.source)
      .writeKey(`${KEY}\n`)
      .then(
        () => '',
        (error: Error) => error.message,
      );
    expect(failure).not.toContain(KEY);
    expect(failure).not.toContain(OTHER);
  });
});

describe('discovery cannot erase a keychain placement', () => {
  test('unavailable on first use fails closed for reads, writes and doctor', async () => {
    const files = folder();
    const value = new KeyPlacement({
      files: files.files,
      keychain: async () => ({ kind: 'unavailable', sentence: "can't open: keychain unavailable" }),
    });
    await expect(value.readKey()).rejects.toThrow("can't open");
    await expect(value.writeKey(KEY)).rejects.toThrow("can't open");
    await expect(value.report()).rejects.toThrow("can't open");
    expect(files.text.size).toBe(0);
  });
  test('missing gjs is named for a pristine desktop and for its existing file key', async () => {
    const files = folder();
    const value = new KeyPlacement({
      files: files.files,
      keychain: async () => ({ kind: 'absent', reason: 'install gjs to use the Secret Service' }),
    });
    expect((await value.report()).protects).toContain(
      'key: file beside the store - install gjs to use the Secret Service',
    );
    await value.writeKey(KEY);
    expect((await value.report()).protects).toContain('install gjs');
    await expect(value.writeKey(OTHER)).rejects.toThrow('already exists');
    expect(files.text.get('key')).toBe(KEY);
  });
  test('an Accounts-only document prevents file birth even when the helper is absent', async () => {
    const files = folder();
    const value = new KeyPlacement({
      files: files.files,
      keychain: async () => ({ kind: 'absent', reason: 'install gjs to use the Secret Service' }),
      hasSealedDocuments: async () => true,
    });
    await expect(value.readKey()).rejects.toThrow('set this machine up again');
    await expect(value.writeKey(KEY)).rejects.toThrow('set this machine up again');
    await expect(value.report()).rejects.toThrow('set this machine up again');
    expect(files.text.size).toBe(0);
  });
});
