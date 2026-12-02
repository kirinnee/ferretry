import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { KIRO_RELEASE_HOST } from '../../contract/index.ts';
import { downloadVerified } from '../../daemon/lib/install.ts';
import { KIRO_RELEASES, KIRO_VERSION, releaseFor, type KiroRelease } from '../../daemon/lib/release.ts';
import manifest from '../../manifest.ts';

describe('the pinned official release', () => {
  test('every pin is an https URL on the one official host with a size and a 64-hex SHA-256, for the pinned version', () => {
    expect(KIRO_RELEASES.length).toBeGreaterThanOrEqual(3);
    for (const release of KIRO_RELEASES) {
      const url = new URL(release.url);
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe(KIRO_RELEASE_HOST);
      expect(url.pathname.startsWith(`/stable/${KIRO_VERSION}/`)).toBe(true);
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(Number.isSafeInteger(release.bytes) && release.bytes > 1_000_000).toBe(true);
    }
  });
  test('the manifest declares that host as the only network and never installs through npm', () => {
    expect(manifest.permissions?.network).toEqual([KIRO_RELEASE_HOST]);
    expect(JSON.stringify(KIRO_RELEASES)).not.toContain('npm');
  });
  test('uname picks the matching release, and a machine without one gets none', () => {
    expect(releaseFor('Linux x86_64\n')?.target).toBe('linux-x86_64');
    expect(releaseFor('Linux aarch64')?.target).toBe('linux-aarch64');
    expect(releaseFor('Darwin arm64')?.target).toBe('darwin-universal');
    expect(releaseFor('Darwin x86_64')?.target).toBe('darwin-universal');
    expect(releaseFor('FreeBSD amd64')).toBeUndefined();
    expect(releaseFor('Linux riscv64')).toBeUndefined();
    expect(releaseFor('')).toBeUndefined();
  });
});

describe('the download is verified before anything is written', () => {
  const body = new TextEncoder().encode('synthetic kiro release bytes');
  const pin = (over: Partial<KiroRelease> = {}): KiroRelease => ({
    target: 'linux-x86_64',
    url: `https://${KIRO_RELEASE_HOST}/stable/${KIRO_VERSION}/kirocli-x86_64-linux.tar.gz`,
    bytes: body.byteLength,
    sha256: createHash('sha256').update(body).digest('hex'),
    ...over,
  });
  async function run(release: KiroRelease, served: Uint8Array | Response) {
    const urls: string[] = [];
    const fetch = {
      request: async (url: string | URL) => {
        urls.push(String(url));
        return served instanceof Response ? served : new Response(served as unknown as BodyInit);
      },
    };
    const result = await downloadVerified({ fetch }, release).then(
      bytes => ({ ok: true as const, bytes }),
      (error: Error) => ({ ok: false as const, message: error.message }),
    );
    return { result, urls };
  }
  test('bytes that match the pinned size and hash are returned from the pinned URL', async () => {
    const { result, urls } = await run(pin(), body);
    expect(result).toEqual({ ok: true, bytes: body });
    expect(urls).toEqual([pin().url]);
  });
  test('a different hash, a short body, a long body and a server error are all thrown away', async () => {
    const other = new TextEncoder().encode('synthetic kiro release bytez');
    expect((await run(pin(), other)).result).toMatchObject({
      ok: false,
      message: expect.stringContaining('thrown away'),
    });
    expect((await run(pin(), body.slice(0, 5))).result).toMatchObject({ ok: false });
    expect((await run(pin({ bytes: body.byteLength - 1 }), body)).result).toMatchObject({ ok: false });
    expect((await run(pin(), new Response('no', { status: 503 }))).result).toMatchObject({
      ok: false,
      message: expect.stringContaining('503'),
    });
  });
});
