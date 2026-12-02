import { describe, expect, test } from 'bun:test';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { unpackPinnedArchive, type PinnedArchive } from '../../contract/index.ts';

const body = new TextEncoder().encode('synthetic archive bytes');
const DESTINATION = '/downloads/tool/stage' as FencedPath;
const hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');

async function world(served: () => Response, tar: { exitCode?: number; truncated?: boolean } = {}) {
  const requested: string[] = [];
  const spawned: { program: string; args: readonly string[]; stdin: unknown; sealed: unknown }[] = [];
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return served();
      },
    },
    spawn: {
      runBytes: async (program: string, args: readonly string[], options?: { stdin?: unknown; sealed?: unknown }) => {
        spawned.push({ program, args, stdin: options?.stdin, sealed: options?.sealed });
        return {
          exitCode: tar.exitCode ?? 0,
          signal: null,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          stdoutTruncated: tar.truncated ?? false,
          stderrTruncated: false,
        };
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'spawn'>;
  const pin: PinnedArchive = {
    url: 'https://releases.example.test/tool.tar.gz',
    bytes: body.byteLength,
    sha256: await hex(body),
  };
  return { kernel, requested, spawned, pin };
}
const options = (w: Awaited<ReturnType<typeof world>>, strip?: number) => ({
  label: 'Tool',
  pin: w.pin,
  members: ['pkg/bin/tool', 'pkg/lib'],
  destination: DESTINATION,
  ...(strip === undefined ? {} : { strip }),
});

describe('the pinned-archive tree unpack any plugin can use', () => {
  test('verified bytes go to tar on stdin and only the named members are unpacked under the destination', async () => {
    const w = await world(() => new Response(body as unknown as BodyInit));
    expect(await unpackPinnedArchive(w.kernel, options(w, 1))).toEqual({ installed: true });
    expect(w.requested).toEqual([w.pin.url]);
    expect(w.spawned).toEqual([
      {
        program: 'tar',
        args: ['-xzf', '-', '-C', DESTINATION, '--no-same-owner', '--strip-components=1', 'pkg/bin/tool', 'pkg/lib'],
        stdin: body,
        sealed: true,
      },
    ]);
  });

  test('no strip is asked for when none is given', async () => {
    const w = await world(() => new Response(body as unknown as BodyInit));
    await unpackPinnedArchive(w.kernel, options(w));
    expect(w.spawned[0]?.args).not.toContainEqual(expect.stringContaining('--strip-components'));
  });

  test('a wrong hash, an overrun, a redirect or a 503 never reach tar', async () => {
    const served: (() => Response)[] = [
      () => new Response(new TextEncoder().encode('synthetic archive bytez') as unknown as BodyInit),
      () => new Response(new TextEncoder().encode('synthetic archive bytes, and more') as unknown as BodyInit),
      () => new Response(null, { status: 302, headers: { location: '/elsewhere' } }),
      () => new Response(null, { status: 503 }),
    ];
    for (const next of served) {
      const w = await world(next);
      expect((await unpackPinnedArchive(w.kernel, options(w))).installed).toBe(false);
      expect(w.spawned).toEqual([]);
    }
  });

  test('a tar that fails, or talks past its cap, is one plain sentence naming the plugin’s label', async () => {
    for (const script of [{ exitCode: 2 }, { truncated: true }]) {
      const w = await world(() => new Response(body as unknown as BodyInit), script);
      expect(await unpackPinnedArchive(w.kernel, options(w))).toEqual({
        installed: false,
        sentence: 'The Tool release could not be unpacked.',
      });
    }
  });

  test('a thrown value that is not an error still ends as a plain sentence', async () => {
    const w = await world(() => {
      throw 'offline';
    });
    expect(await unpackPinnedArchive(w.kernel, options(w))).toEqual({
      installed: false,
      sentence: 'Tool could not be installed.',
    });
  });
});
