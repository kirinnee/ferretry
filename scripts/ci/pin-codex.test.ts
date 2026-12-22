import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { binaryPath, install, readPin, sha256 } from './pin-codex.ts';

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-codex-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const bytes = new TextEncoder().encode('pretend tarball');
const pin = {
  version: '0.170.0',
  url: 'https://example.invalid/c.tgz',
  sha256: sha256(bytes),
  member: 'package/vendor/bin/codex',
};
// Stands in for `tar`: writes the member where tar would.
const fakeTar = (_tarball: string, member: string, into: string): void => {
  mkdirSync(join(into, member, '..'), { recursive: true });
  writeFileSync(join(into, member), '#!/bin/sh\necho "codex-cli 0.170.0"\n');
};

test('the committed pin is well-formed and names the version the Codex tests assert', () => {
  const real = readPin();
  expect(real.version).toBe('0.170.0');
  expect(real.url).toMatch(/^https:\/\//u);
  const turns = readFileSync('packages/plugins/codex/tests/sit/protocol-turns.test.ts', 'utf8');
  expect(turns).toContain(`codex-cli ${real.version}`);
});

test('a download whose hash differs from the pin is refused and unpacks nothing', async () => {
  const cache = temp();
  let unpacked = false;
  const wrong = new TextEncoder().encode('swapped file');
  await expect(
    install(
      pin,
      cache,
      async () => wrong,
      () => {
        unpacked = true;
      },
    ),
  ).rejects.toThrow(/refusing to unpack/u);
  expect(unpacked).toBe(false);
  expect(existsSync(binaryPath(pin, cache))).toBe(false);
});

test('a good download installs an executable binary once and is not downloaded again', async () => {
  const cache = temp();
  let downloads = 0;
  const get = async () => {
    downloads += 1;
    return bytes;
  };
  const first = await install(pin, cache, get, fakeTar);
  expect(first).toBe(binaryPath(pin, cache));
  expect((await Bun.file(first).stat()).mode & 0o111).not.toBe(0);
  expect(await install(pin, cache, get, fakeTar)).toBe(first);
  expect(downloads).toBe(1);
});

test('a tarball without the named member is an error, not a missing file later', async () => {
  const cache = temp();
  await expect(
    install(
      pin,
      cache,
      async () => bytes,
      () => {},
    ),
  ).rejects.toThrow(/is not in the tarball/u);
});

test('a pin with a member that climbs out is refused', () => {
  const dir = temp();
  const path = join(dir, 'pin.json');
  writeFileSync(path, JSON.stringify({ ...pin, member: 'package/../../etc/passwd' }));
  expect(() => readPin(path)).toThrow(/must hold/u);
});
