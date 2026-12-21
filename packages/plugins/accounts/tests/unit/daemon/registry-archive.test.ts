import { describe, expect, test } from 'bun:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { publishableArchive } from '../../../daemon/features/registry-run/lib/archive.ts';

const archive = async (manifest: string, extra: Record<string, string> = {}) =>
  await new Bun.Archive({ 'package/package.json': manifest, ...extra }, { compress: 'gzip' }).bytes();
const good = await archive('{"name":"fixture","version":"1.0.0"}', { 'package/index.js': 'module.exports=1;' });
/** Repair only the checksum after mutating a tar header, so the test reaches the intended structural refusal. */
function checksum(bytes: Uint8Array) {
  bytes.fill(32, 148, 156);
  const sum = bytes.subarray(0, 512).reduce((n, x) => n + x, 0);
  bytes.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
}
function mutate(fn: (tar: Uint8Array) => void) {
  const tar = new Uint8Array(gunzipSync(good));
  fn(tar);
  return gzipSync(tar);
}

describe('prepared npm archives cannot configure credential delivery', () => {
  test('accepts ordinary npm-pack files, including a ustar prefix', async () => {
    expect(publishableArchive(good)).toBe(true);
    const prefixed = mutate(t => {
      t.fill(0, 0, 100);
      t.set(new TextEncoder().encode('package.json'), 0);
      t.set(new TextEncoder().encode('package'), 345);
      checksum(t);
    });
    expect(publishableArchive(prefixed)).toBe(true);
  });
  test('refuses every publishConfig before credentials exist, including registry/proxy/script settings and an empty object', async () => {
    for (const publishConfig of [
      {},
      { registry: 'https://elsewhere.invalid' },
      { 'https-proxy': 'http://127.0.0.1:1', 'strict-ssl': false },
      { 'ignore-scripts': false },
      null,
    ])
      expect(
        publishableArchive(await archive(JSON.stringify({ name: 'fixture', version: '1.0.0', publishConfig }))),
      ).toBe(false);
  });
  test('refuses malformed gzip, tar alignment, invalid manifests and archives with no manifest', async () => {
    expect(publishableArchive(new Uint8Array([0x1f, 0x8b]))).toBe(false);
    expect(publishableArchive(gzipSync(new Uint8Array(513)))).toBe(false);
    for (const json of ['{', 'null', '[]', '42', '"manifest"'])
      expect(publishableArchive(await archive(json))).toBe(false);
    expect(publishableArchive(await new Bun.Archive({ 'package/index.js': 'x' }, { compress: 'gzip' }).bytes())).toBe(
      false,
    );
    expect(publishableArchive(gzipSync(new Uint8Array()))).toBe(false);
  });
  test('refuses bad checksums, non-ustar headers, binary sizes, truncated content and unsupported member types', () => {
    const changes = [
      (t: Uint8Array) => {
        t[0] = t[0] === 65 ? 66 : 65;
      },
      (t: Uint8Array) => {
        t.fill(0, 257, 263);
        checksum(t);
      },
      (t: Uint8Array) => {
        t[124] = 0x80;
        checksum(t);
      },
      (t: Uint8Array) => {
        t.set(new TextEncoder().encode('77777777777\0'), 124);
        checksum(t);
      },
      ...[49, 50, 51, 52, 54, 55, 103, 120].map(type => (t: Uint8Array) => {
        t[156] = type;
        checksum(t);
      }),
    ];
    for (const change of changes) expect(publishableArchive(mutate(change))).toBe(false);
  });
  test('refuses traversal, noncanonical names, duplicate paths and appended archive data', () => {
    for (const path of [
      'else/package.json',
      'package/../package.json',
      'package/./package.json',
      'package//package.json',
      'package/\\package.json',
      '/package/package.json',
    ]) {
      expect(
        publishableArchive(
          mutate(t => {
            t.fill(0, 0, 100);
            t.set(new TextEncoder().encode(path), 0);
            checksum(t);
          }),
        ),
      ).toBe(false);
    }
    const tar = new Uint8Array(gunzipSync(good));
    const duplicate = new Uint8Array(tar.length + 1024);
    duplicate.set(tar.subarray(0, 1024));
    duplicate.set(tar, 1024);
    expect(publishableArchive(gzipSync(duplicate))).toBe(false);
    const appended = new Uint8Array(tar.length * 2);
    appended.set(tar);
    appended.set(tar, tar.length);
    expect(publishableArchive(gzipSync(appended))).toBe(false);
    expect(publishableArchive(gzipSync(tar.subarray(0, 2048)))).toBe(false);
  });
  test('refuses a directory manifest, a directory carrying content and an oversized manifest', () => {
    for (const change of [
      (t: Uint8Array) => {
        t[156] = 53;
        checksum(t);
      },
      (t: Uint8Array) => {
        t[156] = 53;
        t.set(new TextEncoder().encode('00000000000\0'), 124);
        checksum(t);
      },
      (t: Uint8Array) => {
        t.set(new TextEncoder().encode('00004000001\0'), 124);
        checksum(t);
      },
    ])
      expect(publishableArchive(mutate(change))).toBe(false);
  });
});

test('allows an ordinary empty directory and a NUL regular-file type; refuses an archive with too many entries', async () => {
  const tar = new Uint8Array(gunzipSync(good));
  const directory = tar.slice(0, 512);
  directory.fill(0, 0, 100);
  directory.set(new TextEncoder().encode('package/'));
  directory[156] = 53;
  directory.set(new TextEncoder().encode('00000000000\0'), 124);
  checksum(directory);
  const withDirectory = new Uint8Array(tar.length + 512);
  withDirectory.set(directory);
  withDirectory.set(tar, 512);
  expect(publishableArchive(gzipSync(withDirectory))).toBe(true);
  expect(
    publishableArchive(
      mutate(t => {
        t[156] = 0;
        checksum(t);
      }),
    ),
  ).toBe(true);
  const files: Record<string, string> = { 'package/package.json': '{}' };
  for (let i = 0; i < 10_000; i++) files[`package/file-${i}`] = '';
  expect(publishableArchive(await new Bun.Archive(files, { compress: 'gzip' }).bytes())).toBe(false);
});
