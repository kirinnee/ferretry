#!/usr/bin/env bun
/**
 * ONE CODEX FOR EVERY SIT (config/codex-pin.json). The Codex SIT tests (packages/plugins/codex/tests/sit/) launch the pinned release named by
 * CODEX_SIT_BINARY and used to SKIP, with exit 0, wherever it was unset: on the test servers and on GitHub's SIT job, so a green SIT proved nothing
 * about Codex. This installs the ONE pinned build (the npm platform package of @openai/codex, a static musl binary) into a user cache, verifies the
 * tarball's SHA-256 before it unpacks a byte, and prints the path of the `codex` binary. Nothing is installed system-wide and no login is read.
 *
 *   bun scripts/ci/pin-codex.ts            prints the binary path (installs first when missing); prints nothing off Linux x64, or with FY_CODEX_PIN=0
 *   bun scripts/ci/pin-codex.ts --version  prints the pinned version
 *
 * A download whose hash differs from the pin is refused loudly and never unpacked. FY_CODEX_CACHE moves the cache (default ~/.cache/ferretry/codex).
 * Only the one member the pin names is extracted, by `tar`, which the runners and servers carry.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Pin {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly member: string;
}

export const PIN_PATH = 'config/codex-pin.json';

export const readPin = (path = PIN_PATH): Pin => {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Pin>;
  if (
    !/^\d+\.\d+\.\d+$/u.test(raw.version ?? '') ||
    typeof raw.url !== 'string' ||
    !raw.url.startsWith('https://') ||
    !/^[0-9a-f]{64}$/u.test(raw.sha256 ?? '') ||
    !/^package\/[\w./-]+$/u.test(raw.member ?? '') ||
    (raw.member ?? '').split('/').includes('..')
  )
    throw new Error(
      `${path} must hold a three-part "version", an https "url", a 64-hex "sha256" and a "member" inside package/`,
    );
  return { version: raw.version!, url: raw.url, sha256: raw.sha256!, member: raw.member! };
};

export const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

export const binaryPath = (pin: Pin, cache: string): string => join(cache, pin.version, 'codex');

/** Installs (once) and returns the binary path. The tarball is hashed before `tar` sees it; a mismatch throws and unpacks nothing. */
export const install = async (
  pin: Pin,
  cache: string,
  download: (url: string) => Promise<Uint8Array>,
  extractMember: (tarball: string, member: string, into: string) => void = tarExtract,
): Promise<string> => {
  const binary = binaryPath(pin, cache);
  if (existsSync(binary)) return binary;
  const bytes = await download(pin.url);
  const got = sha256(bytes);
  if (got !== pin.sha256)
    throw new Error(
      `❌ Codex ${pin.version}: the download hashes to ${got}, the pin says ${pin.sha256}; refusing to unpack it (config/codex-pin.json)`,
    );
  const staging = join(cache, `${pin.version}.part-${String(process.pid)}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const tarball = join(staging, 'codex.tgz');
  writeFileSync(tarball, bytes);
  extractMember(tarball, pin.member, staging);
  const unpacked = join(staging, pin.member);
  if (!existsSync(unpacked)) throw new Error(`❌ Codex ${pin.version}: ${pin.member} is not in the tarball`);
  chmodSync(unpacked, 0o755);
  const final = join(cache, pin.version);
  rmSync(final, { recursive: true, force: true });
  mkdirSync(final, { recursive: true });
  renameSync(unpacked, binary);
  rmSync(staging, { recursive: true, force: true });
  return binary;
};

function tarExtract(tarball: string, member: string, into: string): void {
  const run = Bun.spawnSync(['tar', '-xzf', tarball, '-C', into, member], { stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`❌ tar could not unpack ${member}: ${run.stderr.toString().trim()}`);
}

const main = async (): Promise<number> => {
  const pin = readPin();
  if (process.argv.includes('--version')) {
    console.log(pin.version);
    return 0;
  }
  if (process.env.FY_CODEX_PIN === '0' || process.platform !== 'linux' || process.arch !== 'x64') return 0;
  const cache = process.env.FY_CODEX_CACHE ?? join(process.env.HOME ?? '/tmp', '.cache', 'ferretry', 'codex');
  try {
    mkdirSync(cache, { recursive: true });
    const binary = await install(pin, cache, async url => {
      console.error(`⬇️  Codex ${pin.version} (once; cached in ${cache})`);
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
      return new Uint8Array(await response.arrayBuffer());
    });
    const seen = Bun.spawnSync([binary, '--version']).stdout.toString().trim();
    if (seen !== `codex-cli ${pin.version}`)
      throw new Error(`❌ the installed Codex says "${seen}", the pin is ${pin.version}`);
    console.log(binary);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

if (import.meta.main) process.exit(await main());
