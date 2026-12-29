#!/usr/bin/env bun
/**
 * ONE CHROME FOR EVERY RUN (config/chrome-pin.json). GitHub's runners carry Chrome 156 while the test servers' home profile carried 154, so a
 * green browser run on a server proved nothing about GitHub (train 18: the same visual number read 15.67 on one and 14.855 on the other). This
 * installs the ONE pinned build — Chrome for Testing, the same source as stable at that version number — into a user cache, verifies its
 * SHA-256 before it unpacks a byte, and prints the directory that holds a `google-chrome` for the front of `PATH`. Nothing is installed system-wide.
 *
 *   bun scripts/ci/pin-chrome.ts            prints the bin directory (install first when missing); prints nothing off Linux x64, outside CI (CI=true) unless
 *                                           FY_CHROME_PIN=1, or with FY_CHROME_PIN=0
 *   bun scripts/ci/pin-chrome.ts --version  prints the pinned version
 *
 * A download whose hash differs from the pin is refused loudly and never unpacked, so a swapped file cannot become the browser every test trusts.
 * FY_CHROME_CACHE moves the cache (default ~/.cache/ferretry/chrome). The unpacker is here because the runners carry no `unzip`.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';

export interface Pin {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}

export const PIN_PATH = 'config/chrome-pin.json';

export const readPin = (path = PIN_PATH): Pin => {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Pin>;
  if (
    !/^\d+\.\d+\.\d+\.\d+$/u.test(raw.version ?? '') ||
    typeof raw.url !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(raw.sha256 ?? '')
  )
    throw new Error(`${path} must hold a four-part "version", a "url" and a 64-hex "sha256"`);
  return { version: raw.version!, url: raw.url, sha256: raw.sha256! };
};

export interface Entry {
  readonly name: string;
  readonly mode: number;
  readonly data: Buffer;
}

/** Reads every file entry of a zip (stored or deflated; no zip64, which a 150 MB browser never needs). A name that climbs out is refused. */
export const unzip = (zip: Buffer): Entry[] => {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip: no end-of-central-directory record');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out: Entry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('zip central directory is damaged');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    if (name.startsWith('/') || name.split('/').includes('..'))
      throw new Error(`zip entry ${name} climbs out of its folder`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error(`zip entry ${name} uses method ${String(method)}`);
    out.push({ name, mode, data: method === 0 ? Buffer.from(raw) : inflateRawSync(raw) });
  }
  return out;
};

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** Unpacks into `into`: executables keep their bit, a symlink entry becomes a symlink that stays inside `into`. */
export const extract = (entries: readonly Entry[], into: string): void => {
  const root = resolve(into);
  for (const entry of entries) {
    const target = resolve(root, entry.name);
    if (!target.startsWith(`${root}/`)) throw new Error(`zip entry ${entry.name} climbs out of its folder`);
    mkdirSync(dirname(target), { recursive: true });
    if ((entry.mode & S_IFMT) === S_IFLNK) {
      const link = entry.data.toString('utf8');
      if (!resolve(dirname(target), link).startsWith(`${root}/`))
        throw new Error(`zip link ${entry.name} points out of its folder`);
      symlinkSync(link, target);
    } else {
      writeFileSync(target, entry.data);
      chmodSync(target, (entry.mode & 0o111) !== 0 ? 0o755 : 0o644);
    }
  }
};

export const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/** Where this pin lives and whether it is installed: the bin directory holds `google-chrome` -> the unpacked binary. */
export const layout = (pin: Pin, cache: string) => {
  const base = join(cache, pin.version);
  return { base, bin: join(base, 'bin'), chrome: join(base, 'chrome-linux64', 'chrome') };
};

export const install = async (
  pin: Pin,
  cache: string,
  download: (url: string) => Promise<Uint8Array>,
): Promise<string> => {
  const where = layout(pin, cache);
  if (existsSync(join(where.bin, 'google-chrome')) && existsSync(where.chrome)) return where.bin;
  const bytes = await download(pin.url);
  const got = sha256(bytes);
  if (got !== pin.sha256)
    throw new Error(
      `❌ Chrome ${pin.version}: the download hashes to ${got}, the pin says ${pin.sha256}; refusing to unpack it (config/chrome-pin.json)`,
    );
  const staging = `${where.base}.part-${String(process.pid)}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  extract(unzip(Buffer.from(bytes)), staging);
  mkdirSync(join(staging, 'bin'), { recursive: true });
  symlinkSync('../chrome-linux64/chrome', join(staging, 'bin', 'google-chrome'));
  rmSync(where.base, { recursive: true, force: true });
  renameSync(staging, where.base);
  return where.bin;
};

const main = async (): Promise<number> => {
  const pin = readPin();
  if (process.argv.includes('--version')) {
    console.log(pin.version);
    return 0;
  }
  // On in CI and on the test servers (CI=true), or wherever FY_CHROME_PIN=1; a developer's own machine keeps its own Chrome unless asked.
  const wanted = process.env.FY_CHROME_PIN === '1' || (process.env.CI === 'true' && process.env.FY_CHROME_PIN !== '0');
  if (!wanted || process.platform !== 'linux' || process.arch !== 'x64') return 0;
  const cache = process.env.FY_CHROME_CACHE ?? join(process.env.HOME ?? '/tmp', '.cache', 'ferretry', 'chrome');
  try {
    console.log(
      await install(pin, cache, async url => {
        console.error(`⬇️  Chrome ${pin.version} (once; cached in ${cache})`);
        const response = await fetch(url);
        if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
        return new Uint8Array(await response.arrayBuffer());
      }),
    );
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

if (import.meta.main) process.exit(await main());
