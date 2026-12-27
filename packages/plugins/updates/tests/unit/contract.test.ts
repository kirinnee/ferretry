import { describe, expect, test } from 'bun:test';
import { fakeUpdates, updatesConformance } from '../../contract/testing/index.ts';
import {
  DAEMON_RELEASE_KEYS,
  DAEMON_RELEASE_SIGNATURE_CONTEXT,
  DaemonUpdateSettingsPatchSchema,
  DaemonUpdateStartRequestSchema,
  UpdatesConfigSchema,
  updatesLoosens,
} from '../../contract/index.ts';

updatesConformance('fakeUpdates', () => fakeUpdates({ available: true, latest: '5.0.1' }));

describe('updates wire', () => {
  test('an update names the version the person agreed to, and nothing else', () => {
    expect(DaemonUpdateStartRequestSchema.safeParse({ target: '5.0.1', when: 'now' }).success).toBe(true);
    expect(
      DaemonUpdateStartRequestSchema.safeParse({ target: '5.0.1', when: 'now', confirmMidTurn: true }).success,
    ).toBe(false);
  });
  test('turning on automatic installs is held for the owner; turning it off is not', () => {
    const off = { autoInstall: false, removeOldCopies: false };
    expect(updatesLoosens(off, { ...off, autoInstall: true })).toHaveLength(1);
    expect(updatesLoosens({ ...off, autoInstall: true }, off)).toEqual([]);
  });
  test('letting an update delete old copies is held for the owner, also in a file that is new; turning it off is not', () => {
    const off = { autoInstall: false, removeOldCopies: false };
    const on = { ...off, removeOldCopies: true };
    for (const before of [off, undefined])
      expect(updatesLoosens(before, on)).toEqual([
        'an update deletes old copies of your data: the newest 3 stay, and one at least a day old',
      ]);
    expect(updatesLoosens(on, off)).toEqual([]);
    expect(updatesLoosens(on, on)).toEqual([]);
    expect(updatesLoosens(off, { autoInstall: true, removeOldCopies: true })).toHaveLength(2);
  });
  test('a change of the settings names at least one', () => {
    expect(DaemonUpdateSettingsPatchSchema.safeParse({ removeOldCopies: true }).success).toBe(true);
    expect(DaemonUpdateSettingsPatchSchema.safeParse({}).success).toBe(false);
  });
});

describe('release signing and the first release', () => {
  test('the signing context is the line the signer reads, and every trusted key is a real Ed25519 public key', async () => {
    expect(DAEMON_RELEASE_SIGNATURE_CONTEXT).toBe('ferretry-daemon-release-v1\n');
    // An empty list would make every standalone install refuse its updates.
    expect(DAEMON_RELEASE_KEYS.length).toBeGreaterThan(0);
    for (const key of DAEMON_RELEASE_KEYS) {
      expect(key).toMatch(/^[A-Za-z0-9_-]+$/u);
      const der = Buffer.from(key, 'base64url');
      const imported = await crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, true, ['verify']);
      expect(Buffer.from(await crypto.subtle.exportKey('spki', imported)).toString('base64url')).toBe(key);
    }
  });
  test('5.0.0 ships with automatic installs off, and no update deletes a copy', () => {
    expect(UpdatesConfigSchema.parse({})).toEqual({ autoInstall: false, removeOldCopies: false });
  });
});
