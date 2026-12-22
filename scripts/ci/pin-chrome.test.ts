import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { extract, install, readPin, sha256, unzip, type Pin } from './pin-chrome.ts';

interface Item {
  readonly name: string;
  readonly data: string;
  readonly mode: number;
  readonly deflate?: boolean;
}

/** A tiny zip writer: enough to build the fixture a real Chrome zip is read like. */
const zipOf = (items: readonly Item[]): Buffer => {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const raw = Buffer.from(item.data);
    const body = item.deflate ? deflateRawSync(raw) : raw;
    const name = Buffer.from(item.name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(item.deflate ? 8 : 0, 8);
    header.writeUInt32LE(Bun.hash.crc32(raw) >>> 0, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(item.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(Bun.hash.crc32(raw) >>> 0, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE((item.mode << 16) >>> 0, 38);
    entry.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([entry, name]));
    parts.push(header, name, body);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
};

const chromeZip = zipOf([
  {
    name: 'chrome-linux64/chrome',
    data: '#!/bin/sh\necho "Google Chrome 156.0.8078.47"\n',
    mode: 0o100755,
    deflate: true,
  },
  { name: 'chrome-linux64/locales/en-US.pak', data: 'pak', mode: 0o100644 },
  { name: 'chrome-linux64/libfoo.so', data: 'libfoo.so.1', mode: 0o120777 },
]);

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pin-chrome-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pinFor = (zip: Buffer): Pin => ({
  version: '156.0.8078.47',
  url: 'https://example.invalid/chrome.zip',
  sha256: sha256(zip),
});

test('unzip reads stored and deflated entries with their modes', () => {
  const entries = unzip(chromeZip);
  expect(entries.map(e => e.name)).toEqual([
    'chrome-linux64/chrome',
    'chrome-linux64/locales/en-US.pak',
    'chrome-linux64/libfoo.so',
  ]);
  expect(entries[0]!.data.toString()).toContain('Google Chrome 156');
  expect(entries[0]!.mode & 0o111).not.toBe(0);
});

test('extract keeps the executable bit and makes a symlink entry a symlink', () => {
  extract(unzip(chromeZip), dir);
  expect(statSync(join(dir, 'chrome-linux64/chrome')).mode & 0o111).not.toBe(0);
  expect(statSync(join(dir, 'chrome-linux64/locales/en-US.pak')).mode & 0o111).toBe(0);
  expect(lstatSync(join(dir, 'chrome-linux64/libfoo.so')).isSymbolicLink()).toBe(true);
  expect(readlinkSync(join(dir, 'chrome-linux64/libfoo.so'))).toBe('libfoo.so.1');
});

test('an entry that climbs out of the folder is refused, and so is a link that points out', () => {
  expect(() => unzip(zipOf([{ name: '../evil', data: 'x', mode: 0o100644 }]))).toThrow('climbs out');
  expect(() => extract([{ name: 'a/link', mode: 0o120777, data: Buffer.from('../../etc/passwd') }], dir)).toThrow(
    'points out',
  );
});

test('install refuses a download whose hash differs from the pin and unpacks nothing', async () => {
  const pin = { ...pinFor(chromeZip), sha256: 'a'.repeat(64) };
  await expect(install(pin, dir, async () => chromeZip)).rejects.toThrow('refusing to unpack');
  expect(existsSync(join(dir, pin.version))).toBe(false);
});

test('install unpacks a matching download once, links google-chrome, and a second call downloads nothing', async () => {
  const pin = pinFor(chromeZip);
  let downloads = 0;
  const fetchZip = async () => (downloads++, chromeZip);
  const bin = await install(pin, dir, fetchZip);
  expect(bin).toBe(join(dir, pin.version, 'bin'));
  expect(readFileSync(join(bin, 'google-chrome'), 'utf8')).toContain('Google Chrome 156');
  expect(await install(pin, dir, fetchZip)).toBe(bin);
  expect(downloads).toBe(1);
});

test('the pin file must hold a real version and a 64-hex hash', () => {
  const path = join(dir, 'pin.json');
  writeFileSync(path, JSON.stringify({ version: '156.0.8078.47', url: 'u', sha256: 'PENDING' }));
  expect(() => readPin(path)).toThrow('64-hex');
  writeFileSync(path, JSON.stringify({ version: '156', url: 'u', sha256: 'a'.repeat(64) }));
  expect(() => readPin(path)).toThrow('four-part');
});
