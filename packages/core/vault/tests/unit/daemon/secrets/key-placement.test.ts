import { describe, expect, test } from 'bun:test';
import {
  KeyPlacement,
  RETRY_AFTER_MS,
  type KeyMove,
  type PlacedFile,
} from '../../../../daemon/lib/secrets/key-placement.ts';
import type { KeyLocation, KeySetting, VaultKeySource } from '../../../../daemon/lib/secrets/key-source.ts';
import { SecretStoreError } from '../../../../daemon/lib/secrets/types.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const OTHER = Buffer.alloc(32, 9).toString('base64');

/** The state folder's files in memory; `fail` makes one call throw, so each step of a move can be broken. */
function folder(initial: Partial<Record<PlacedFile, string>> = {}) {
  const text = new Map<PlacedFile, string>(Object.entries(initial) as [PlacedFile, string][]);
  const fail = new Set<string>();
  return {
    text,
    fail,
    files: {
      readText: async (file: PlacedFile) => text.get(file),
      writeText: async (file: PlacedFile, value: string) => {
        if (fail.has(`write:${file}`)) throw new Error('disk');
        text.set(file, value);
      },
      remove: async (file: 'key' | 'moved') => {
        if (fail.has(`remove:${file}`)) throw new Error('disk');
        text.delete(file);
      },
    },
  };
}

/** A keychain in memory. `answer` is what it does to a read; `kept` what a write keeps (a lying keychain keeps something else). */
function keychain(location: KeyLocation = 'secret-service') {
  const state = {
    value: undefined as string | undefined,
    locked: false,
    writes: 0,
    failWrite: false,
    keep: undefined as string | undefined,
  };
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
      state.writes += 1;
      if (state.failWrite) throw new SecretStoreError('unreadable', 'did not answer (write)');
      state.value = state.keep ?? text.trim();
    },
  };
  return { state, source };
}

function placement(options: {
  files: ReturnType<typeof folder>;
  source?: VaultKeySource;
  setting?: KeySetting;
  verify?: (text: string) => Promise<void>;
  now?: () => number;
}) {
  const moves: KeyMove[] = [];
  const verified: string[] = [];
  const value = new KeyPlacement({
    files: options.files.files,
    keychain: async () => options.source,
    setting: () => options.setting ?? 'auto',
    verify:
      options.verify ??
      (async text => {
        verified.push(text);
      }),
    moved: move => moves.push(move),
    now: options.now ?? (() => 0),
  });
  return { value, moves, verified };
}

describe('the vault key moves into a keychain', () => {
  test('a key in the file is written, read back, opened with the read-back key, marked, and only then removed', async () => {
    const files = folder({ key: `${KEY}\n` });
    const { source, state } = keychain();
    const order: string[] = [];
    const { value, moves, verified } = placement({
      files,
      source,
      verify: async text => {
        // The file is still there while the store is opened with the read-back key.
        order.push(files.text.has('key') ? 'verify-with-file-present' : 'verify-file-gone');
        expect(text.trim()).toBe(KEY);
      },
    });

    expect(await value.readKey()).toBe(`${KEY}\n`);

    expect(order).toEqual(['verify-with-file-present']);
    expect(state.value).toBe(KEY);
    expect(files.text.has('key')).toBe(false);
    expect(files.text.get('moved')).toBe('secret-service\n');
    expect(moves).toEqual([{ action: 'moved', from: 'file', to: 'secret-service' }]);
    expect(verified).toEqual([]); // the default verify is replaced above
    // Afterwards every read comes from the keychain.
    expect(await value.readKey()).toBe(`${KEY}\n`);
  });

  test.each([
    ['the keychain cannot be asked first', (s: ReturnType<typeof keychain>) => (s.state.locked = true)],
    ['the keychain refuses the write', (s: ReturnType<typeof keychain>) => (s.state.failWrite = true)],
    [
      'the keychain keeps something else (no read-back match)',
      (s: ReturnType<typeof keychain>) => (s.state.keep = OTHER),
    ],
    ['the keychain already holds a different key', (s: ReturnType<typeof keychain>) => (s.state.value = OTHER)],
  ])('%s: the file stays and the store opens from it', async (_name, break_) => {
    const files = folder({ key: `${KEY}\n` });
    const k = keychain();
    break_(k);
    const { value, moves } = placement({ files, source: k.source });

    expect(await value.readKey()).toBe(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect(files.text.has('moved')).toBe(false);
    expect(moves).toEqual([]);
    const report = await value.report();
    expect(report.location).toBe('file');
    expect(report.problem).toBeString();
    if (k.state.value === OTHER) expect(k.state.value).toBe(OTHER); // never overwritten
  });

  test('the store failing to open with the read-back key leaves the file and no marker', async () => {
    const files = folder({ key: `${KEY}\n` });
    const { value } = placement({
      files,
      source: keychain().source,
      verify: async () => {
        throw new SecretStoreError('undecipherable', 'did not authenticate');
      },
    });

    expect(await value.readKey()).toBe(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect(files.text.has('moved')).toBe(false);
  });

  test('a marker that cannot be written, or a file that cannot be removed, never loses the key', async () => {
    for (const broken of ['write:moved', 'remove:key']) {
      const files = folder({ key: `${KEY}\n` });
      files.fail.add(broken);
      const k = keychain();
      const { value } = placement({ files, source: k.source });

      expect(await value.readKey()).toBe(`${KEY}\n`);

      expect(k.state.value).toBe(KEY);
      if (broken === 'write:moved') expect(files.text.get('key')).toBe(`${KEY}\n`);
    }
  });

  test('a failed move is tried again after five minutes, not before', async () => {
    const files = folder({ key: `${KEY}\n` });
    const k = keychain();
    k.state.locked = true;
    let at = 0;
    const { value } = placement({ files, source: k.source, now: () => at });
    await value.readKey();
    k.state.locked = false;

    at = RETRY_AFTER_MS - 1;
    await value.readKey();
    expect(files.text.has('key')).toBe(true);

    at = RETRY_AFTER_MS;
    await value.readKey();
    expect(files.text.has('key')).toBe(false);
    expect(files.text.get('moved')).toBe('secret-service\n');
  });

  test('two reads at once make one move', async () => {
    const files = folder({ key: `${KEY}\n` });
    const k = keychain();
    const { value, moves } = placement({ files, source: k.source });

    await Promise.all([value.readKey(), value.readKey()]);

    expect(k.state.writes).toBe(1);
    expect(moves).toHaveLength(1);
  });

  test('the file setting, or no keychain on this machine, leaves the key file alone', async () => {
    for (const options of [
      { setting: 'file' as const, source: keychain().source },
      { setting: 'auto' as const, source: undefined },
    ]) {
      const files = folder({ key: `${KEY}\n` });
      const { value } = placement({ files, ...options });

      expect(await value.readKey()).toBe(`${KEY}\n`);

      expect(files.text.get('key')).toBe(`${KEY}\n`);
      expect(files.text.has('moved')).toBe(false);
      const report = await value.report();
      expect(report.location).toBe('file');
      expect(report.protects).toContain('protects against a stray copy of the store file only');
    }
  });
});

describe('damaged is not empty', () => {
  test('a marker and a keychain that does not answer: "can\'t open", no key minted, nothing removed', async () => {
    const files = folder({ moved: 'secret-service\n' });
    const k = keychain();
    k.state.value = KEY;
    k.state.locked = true;
    const { value } = placement({ files, source: k.source });

    await expect(value.readKey()).rejects.toThrow("can't open");
    await expect(value.writeKey(`${OTHER}\n`)).rejects.toThrow('a new one is never made');
    expect(files.text.has('key')).toBe(false);
    expect(k.state.value).toBe(KEY);
  });

  test('a marker and a keychain that holds no key is key_missing, never an empty answer', async () => {
    const files = folder({ moved: 'secret-service\n' });
    const { value } = placement({ files, source: keychain().source });

    const refused = await value.readKey().catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(SecretStoreError);
    expect((refused as SecretStoreError).failure).toBe('key_missing');
    expect((refused as SecretStoreError).message).toContain('not empty');
  });

  test('a marker and no keychain on this machine is a refusal that names the place', async () => {
    const files = folder({ moved: 'macos-keychain\n' });
    const { value } = placement({ files, source: undefined });

    await expect(value.readKey()).rejects.toThrow('the macOS Keychain');
  });

  test('a marker that names a place nobody knows, or a keychain of another kind, is refused', async () => {
    await expect(
      placement({ files: folder({ moved: 'cloud\n' }), source: keychain().source }).value.readKey(),
    ).rejects.toThrow('does not name a place');
    await expect(
      placement({
        files: folder({ moved: 'macos-keychain\n' }),
        source: keychain('secret-service').source,
      }).value.readKey(),
    ).rejects.toThrow("can't open");
  });

  test('an unlocked-later keychain, a leftover file of the same key is cleaned and a different one is left', async () => {
    const same = folder({ moved: 'secret-service\n', key: `${KEY}\n` });
    const k = keychain();
    k.state.value = KEY;
    await placement({ files: same, source: k.source }).value.readKey();
    expect(same.text.has('key')).toBe(false);

    const different = folder({ moved: 'secret-service\n', key: `${OTHER}\n` });
    await placement({ files: different, source: k.source }).value.readKey();
    expect(different.text.get('key')).toBe(`${OTHER}\n`);
  });

  test('no error ever carries the key', async () => {
    const files = folder({ moved: 'secret-service\n' });
    const k = keychain();
    k.state.value = KEY;
    k.state.locked = true;
    const refused = await placement({ files, source: k.source })
      .value.readKey()
      .catch((error: unknown) => error);
    expect(String((refused as Error).message)).not.toContain(KEY);
  });
});

describe('a new key and the setting', () => {
  test('a key minted on a machine with a keychain goes straight into it, marked', async () => {
    const files = folder();
    const k = keychain();
    const { value } = placement({ files, source: k.source });
    expect(await value.readKey()).toBeUndefined();

    await value.writeKey(`${KEY}\n`);

    expect(k.state.value).toBe(KEY);
    expect(files.text.has('key')).toBe(false);
    expect(files.text.get('moved')).toBe('secret-service\n');
  });

  test('a keychain that cannot be written leaves the key in the file and says why', async () => {
    const files = folder();
    const k = keychain();
    k.state.failWrite = true;
    const { value } = placement({ files, source: k.source });

    await value.writeKey(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect((await value.report()).problem).toContain('did not answer');
  });

  test('a keychain that holds a key this daemon did not write is never overwritten by a mint', async () => {
    const files = folder();
    const k = keychain();
    k.state.value = OTHER;
    const { value } = placement({ files, source: k.source });

    await value.writeKey(`${KEY}\n`);

    expect(k.state.value).toBe(OTHER);
    expect(files.text.get('key')).toBe(`${KEY}\n`);
  });

  test('a key in the keychain with a lost marker is adopted and marked, not re-minted', async () => {
    const files = folder();
    const k = keychain();
    k.state.value = KEY;
    const { value } = placement({ files, source: k.source });

    expect(await value.readKey()).toBe(`${KEY}\n`);
    expect(files.text.get('moved')).toBe('secret-service\n');
  });

  test('the file setting writes a new key to the file', async () => {
    const files = folder();
    const k = keychain();
    await placement({ files, source: k.source, setting: 'file' }).value.writeKey(`${KEY}\n`);
    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect(k.state.value).toBeUndefined();
  });

  test('choosing the file after the move brings the key back, checked, and takes the marker away', async () => {
    const files = folder({ moved: 'secret-service\n' });
    const k = keychain();
    k.state.value = KEY;
    const { value, moves } = placement({ files, source: k.source, setting: 'file' });

    expect(await value.readKey()).toBe(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect(files.text.has('moved')).toBe(false);
    expect(moves).toEqual([{ action: 'moved-back', from: 'secret-service', to: 'file' }]);
  });

  test('bringing the key back fails closed: a keychain that holds nothing, or a file that does not read back', async () => {
    const empty = folder({ moved: 'secret-service\n' });
    await expect(
      placement({ files: empty, source: keychain().source, setting: 'file' }).value.readKey(),
    ).rejects.toThrow("can't open");

    const files = folder({ moved: 'secret-service\n' });
    files.files.writeText = async () => undefined; // a write that did not land
    const k = keychain();
    k.state.value = KEY;
    await expect(placement({ files, source: k.source, setting: 'file' }).value.readKey()).rejects.toThrow(
      'did not read back',
    );
    expect(files.text.get('moved')).toBe('secret-service\n');
  });
});

describe('where is the key', () => {
  test('the report names the place and the rule', async () => {
    const moved = placement({ files: folder({ moved: 'secret-service\n' }), source: keychain().source });
    expect(await moved.value.report()).toMatchObject({ location: 'secret-service', rule: 'vault.key.moved' });
    expect((await moved.value.report()).protects).toContain('state folder alone opens nothing');

    const choice = placement({
      files: folder({ moved: 'secret-service\n' }),
      source: keychain().source,
      setting: 'file',
    });
    expect((await choice.value.report()).rule).toContain('key: file');

    const noKeychain = placement({ files: folder({ key: `${KEY}\n` }), source: undefined });
    expect(await noKeychain.value.report()).toMatchObject({
      location: 'file',
      rule: 'no keychain program on this machine',
    });

    const chosen = placement({ files: folder({ key: `${KEY}\n` }), source: keychain().source, setting: 'file' });
    expect((await chosen.value.report()).rule).toBe('config/vault.yaml key: file');

    const pending = placement({ files: folder({ key: `${KEY}\n` }), source: keychain().source });
    expect((await pending.value.report()).rule).toContain('has not completed');
  });
});

describe('a new key and a keychain that keeps something else', () => {
  test('a mint that does not read back stays in the file, and the report says why', async () => {
    const files = folder();
    const k = keychain();
    k.state.keep = OTHER;
    const { value } = placement({ files, source: k.source });

    await value.writeKey(`${KEY}\n`);

    expect(files.text.get('key')).toBe(`${KEY}\n`);
    expect(files.text.has('moved')).toBe(false);
    expect((await value.report()).problem).toContain('did not read back');
  });
});
