import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { HARNESSES, pin, render, type HttpRequest } from '../../../../../scripts/local/pin-npm-harness.ts';

const NAME = '@anthropic-ai/claude-code-linux-x64';
const VERSION = '2.1.337';
const TARBALL = `https://registry.npmjs.org/${NAME}/-/claude-code-linux-x64-${VERSION}.tgz`;
const bytes = new TextEncoder().encode('a pretend tarball');
const sha512 = (data: Uint8Array): string => `sha512-${createHash('sha512').update(data).digest('base64')}`;

/** A registry that answers the version document with `integrity` and the tarball with `served`. */
const registry =
  (integrity: string, served: Uint8Array, tarball = TARBALL): HttpRequest =>
  async input =>
    String(input).endsWith('.tgz')
      ? new Response(served as unknown as BodyInit)
      : Response.json({ version: VERSION, dist: { tarball, integrity } });

describe('the Claude Code bump script', () => {
  test('knows the four platform packages and the one program inside each', () => {
    expect(HARNESSES['claude']?.member).toBe('package/claude');
    expect(Object.keys(HARNESSES['claude']?.packages ?? {})).toEqual([
      'linux-x64',
      'linux-arm64',
      'darwin-x64',
      'darwin-arm64',
    ]);
  });

  test('pins a tarball whose SHA-512 equals the registry integrity, taking our own size and SHA-256', async () => {
    const pinned = await pin(NAME, VERSION, registry(sha512(bytes), bytes));
    expect(pinned).toEqual({
      url: TARBALL,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  });

  test('REFUSES a tarball that does not match the registry integrity', async () => {
    const swapped = new Uint8Array(bytes);
    swapped[0] = (swapped[0] ?? 0) ^ 1;
    await expect(pin(NAME, VERSION, registry(sha512(bytes), swapped))).rejects.toThrow('SHA-512 does not match');
  });

  test('REFUSES a tarball address that is not the registry’s own, and an integrity that is not sha512', async () => {
    await expect(pin(NAME, VERSION, registry(sha512(bytes), bytes, 'https://example.com/claude.tgz'))).rejects.toThrow(
      'unexpected tarball address',
    );
    await expect(pin(NAME, VERSION, registry('sha1-abc', bytes))).rejects.toThrow('sha512 integrity');
  });

  test('writes a release.ts for the plugin with CLAUDE_ names and every row', () => {
    const harness = HARNESSES['claude'];
    if (harness === undefined) throw new Error('no claude entry');
    const text = render(harness, VERSION, [
      { target: 'linux-x64', url: TARBALL, bytes: 1_234_567, sha256: 'a'.repeat(64) },
    ]);
    expect(text).toContain(`export const CLAUDE_VERSION = '${VERSION}';`);
    expect(text).toContain("export const CLAUDE_MEMBER = 'package/claude';");
    expect(text).toContain("key: 'claude-code'");
    expect(text).toContain('bytes: 1_234_567');
  });
});
