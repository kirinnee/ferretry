import { describe, expect, test } from 'bun:test';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedArchive, type PinnedArchive } from '../../contract/index.ts';

const body = new TextEncoder().encode('synthetic archive bytes');
const DESTINATION = '/downloads/tool/1.0/bin/tool' as FencedPath;
const hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');

async function world(served: () => Response, tarExit = 0) {
  const files = new Map<string, Uint8Array>([[DESTINATION, new TextEncoder().encode('existing')]]);
  const requested: string[] = [];
  const tar: { args: readonly string[]; stdin: unknown }[] = [];
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return served();
      },
    },
    roots: {
      root: () => ({
        publish: async (path: string, bytes: Uint8Array) => {
          files.set(path, bytes);
          return { outcome: 'published' };
        },
      }),
    },
    spawn: {
      runBytes: async (_program: string, args: readonly string[], options?: { stdin?: unknown }) => {
        tar.push({ args, stdin: options?.stdin });
        return {
          exitCode: tarExit,
          signal: null,
          stdout: new TextEncoder().encode('new program'),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
  const pin: PinnedArchive = {
    url: 'https://releases.example.test/tool.tar.gz',
    bytes: body.byteLength,
    sha256: await hex(body),
  };
  return { kernel, files, requested, tar, pin };
}
const options = (w: Awaited<ReturnType<typeof world>>) => ({
  label: 'Tool',
  pin: w.pin,
  member: 'bin/tool',
  destination: DESTINATION,
});
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('the pinned-archive install any plugin can use', () => {
  test('verified bytes go to tar on stdin and the member replaces the destination in one publish', async () => {
    const w = await world(() => new Response(body as unknown as BodyInit));
    expect(await installPinnedArchive(w.kernel, options(w))).toEqual({ installed: true });
    expect(w.requested).toEqual([w.pin.url]);
    expect(w.tar).toEqual([{ args: ['-xzOf', '-', 'bin/tool'], stdin: body }]);
    expect(text(w.files.get(DESTINATION))).toBe('new program');
  });
  test('a wrong hash, an overrun, a redirect or a 503 each leave the existing file and never reach tar', async () => {
    const served: (() => Response)[] = [
      () => new Response(new TextEncoder().encode('synthetic archive bytez') as unknown as BodyInit),
      () => new Response(new TextEncoder().encode('synthetic archive bytes, and more') as unknown as BodyInit),
      () => new Response(null, { status: 302, headers: { location: '/elsewhere' } }),
      () => new Response(null, { status: 503 }),
    ];
    for (const next of served) {
      const w = await world(next);
      const done = await installPinnedArchive(w.kernel, options(w));
      expect(done.installed).toBe(false);
      expect(w.tar).toEqual([]);
      expect(w.requested).toEqual([w.pin.url]);
      expect(text(w.files.get(DESTINATION))).toBe('existing');
    }
  });
  test('a failing tar says so by the plugin’s label and keeps the existing file', async () => {
    const w = await world(() => new Response(body as unknown as BodyInit), 1);
    expect(await installPinnedArchive(w.kernel, options(w))).toEqual({
      installed: false,
      sentence: 'The Tool release could not be unpacked.',
    });
    expect(text(w.files.get(DESTINATION))).toBe('existing');
  });
});
