import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  identityPath,
  KeyFileError,
  keyDirectory,
  loadIdentity,
  prepareDirectory,
  saveIdentity,
  stagePendingIdentity,
  WORKER_BIN,
  type WorkerIdentity,
} from '../../agent/key-file.ts';

const SECRET = 'PRIVATE-KEY-BYTES-THAT-MUST-NEVER-SHOW';
const identity: WorkerIdentity = {
  version: 1,
  daemonId: `fy_daemon_${'a'.repeat(43)}` as WorkerIdentity['daemonId'],
  deviceId: `fy_device_id_${'w'.repeat(22)}` as WorkerIdentity['deviceId'],
  daemonName: 'workstation',
  publicKey: 'cHVibGlj',
  privateKey: SECRET,
  appSession: 'A'.repeat(22),
  registeredAt: '2026-12-19T09:00:00.000Z',
};

const roots: string[] = [];
const fresh = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'fyw-key-'));
  roots.push(root);
  return join(root, 'worker');
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (reason) {
    expect(reason).toBeInstanceOf(KeyFileError);
    return (reason as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the worker key file', () => {
  test('is a 0600 file in a 0700 directory, read back whole, and never replaced', () => {
    const directory = fresh();
    saveIdentity(directory, identity);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(identityPath(directory)).mode & 0o777).toBe(0o600);
    expect(loadIdentity(directory)).toEqual(identity);
    expect(refusal(() => saveIdentity(directory, { ...identity, daemonName: 'other' }))).toContain('already has a key');
    expect(loadIdentity(directory)?.daemonName).toBe('workstation');
  });

  test('nothing registered is not an error', () => {
    expect(loadIdentity(fresh())).toBeUndefined();
  });

  test.each([
    ['group-readable file', 0o640],
    ['world-readable file', 0o644],
    ['group-writable file', 0o620],
  ])('refuses a %s with a sentence that names the path and never the key', (_name, mode) => {
    const directory = fresh();
    saveIdentity(directory, identity);
    chmodSync(identityPath(directory), mode);
    const said = refusal(() => loadIdentity(directory));
    expect(said).toContain(identityPath(directory));
    expect(said).toContain(`mode 0${mode.toString(8)}`);
    expect(said).not.toContain(SECRET);
  });

  test('refuses a directory others can enter, a symlinked key file and a damaged file', () => {
    const open = fresh();
    saveIdentity(open, identity);
    chmodSync(open, 0o755);
    expect(refusal(() => loadIdentity(open))).toContain('can be read by other users');

    const linked = fresh();
    mkdirSync(linked, { mode: 0o700 });
    writeFileSync(join(linked, 'real.json'), JSON.stringify(identity), { mode: 0o600 });
    symlinkSync(join(linked, 'real.json'), identityPath(linked));
    expect(refusal(() => loadIdentity(linked))).toContain('not a plain file');

    const damaged = fresh();
    mkdirSync(damaged, { mode: 0o700 });
    writeFileSync(identityPath(damaged), `{"privateKey":"${SECRET}"`, { mode: 0o600 });
    const said = refusal(() => loadIdentity(damaged));
    expect(said).toContain('is damaged');
    expect(said).not.toContain(SECRET);
  });

  test('keeps the key where the environment says, under a name derived from the binary', () => {
    expect(WORKER_BIN).toBe('fyw');
    expect(keyDirectory({ FYW_HOME: '/data/w', HOME: '/h' })).toBe('/data/w');
    expect(keyDirectory({ XDG_CONFIG_HOME: '/x', HOME: '/h' })).toBe(`/x/${WORKER_BIN}`);
    expect(keyDirectory({ HOME: '/h' })).toBe(`/h/.config/${WORKER_BIN}`);
    expect(refusal(() => keyDirectory({}))).toContain('HOME');
  });
});

describe('what the key file refuses and cleans up', () => {
  test('a file or directory owned by someone else is refused, with its path', () => {
    const directory = fresh();
    saveIdentity(directory, identity);
    const me = process.getuid?.() ?? 0;
    expect(loadIdentity(directory, me)?.deviceId).toBe(identity.deviceId);
    const said = refusal(() => loadIdentity(directory, me + 1));
    expect(said).toContain('belongs to another user');
    expect(said).toContain(directory);
    expect(said).not.toContain(SECRET);
  });

  test('a save that fails leaves no temporary key file behind', () => {
    const directory = fresh();
    saveIdentity(directory, identity);
    expect(refusal(() => saveIdentity(directory, identity))).toContain('already has a key');
    // A replacement that cannot be put in place (its name is a directory) removes the key it had written.
    mkdirSync(join(directory, 'identity.pending.json'));
    expect(() => stagePendingIdentity(directory, identity)).toThrow(KeyFileError);
    expect(
      readdirSync(directory)
        .filter(name => name.endsWith('.json'))
        .sort(),
    ).toEqual(['identity.json', 'identity.pending.json']);
  });

  test('a leftover temporary file of an earlier crash does not block the next save', () => {
    const directory = fresh();
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(directory, `identity.json.${process.pid}.tmp`), 'stale');
    saveIdentity(directory, identity);
    expect(loadIdentity(directory)?.deviceId).toBe(identity.deviceId);
  });

  test('preparing the directory makes it 0700 and refuses one others can read', () => {
    const directory = fresh();
    prepareDirectory(directory);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    chmodSync(directory, 0o755);
    expect(refusal(() => prepareDirectory(directory))).toContain('can be read by other users');
  });
});
