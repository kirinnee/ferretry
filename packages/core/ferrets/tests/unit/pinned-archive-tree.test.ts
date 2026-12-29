import { describe, expect, test } from 'bun:test';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { unpackPinnedArchive, type PinnedArchive } from '../../contract/index.ts';

const body = new TextEncoder().encode('synthetic archive bytes');
const DESTINATION = '/downloads/tool/stage' as FencedPath;
const LIMITS = { totalBytes: 10_000, memberBytes: 6_000 };
const hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** One archive entry as `tar` lists it: its type letter, name and size. */
interface Entry {
  readonly type: '-' | 'd' | 'l' | 'h' | 'c' | 'b' | 'p';
  readonly name: string;
  readonly size?: number;
}
const file = (name: string, size = 10): Entry => ({ type: '-', name, size });
const folder = (name: string): Entry => ({ type: 'd', name: `${name}/`, size: 0 });

/** GNU tar's `-tv` line: `perm owner/group size date time name`, a link adding its target. */
const gnu = (entry: Entry): string =>
  `${entry.type}rwxr-xr-x user/group ${entry.size ?? 0} 2026-01-01 00:00 ${entry.name}${
    entry.type === 'l' ? ' -> /etc/passwd' : entry.type === 'h' ? ' link to pkg/bin/tool' : ''
  }`;
/** bsdtar's `-tv` line: `perm links owner group size month day time name`. */
const bsd = (entry: Entry): string =>
  `${entry.type}rwxr-xr-x  1 501 20 ${String(entry.size ?? 0).padStart(8)} Jan  1 00:00 ${entry.name}${
    entry.type === 'l' ? ' -> /etc/passwd' : ''
  }`;

interface Script {
  readonly entries?: readonly Entry[];
  readonly format?: typeof gnu;
  readonly listExit?: number;
  /** The verbose listing for the same archive, when it must differ from what the names say. */
  readonly verbose?: readonly string[];
  readonly names?: readonly string[];
  readonly truncatedListing?: boolean;
  readonly extractExit?: number;
  readonly extractTruncated?: boolean;
}

const DEFAULT_ENTRIES: readonly Entry[] = [folder('pkg/lib'), file('pkg/lib/a.js'), file('pkg/bin/tool', 3_000)];

async function world(served: () => Response, script: Script = {}) {
  const requested: string[] = [];
  const spawned: { program: string; args: readonly string[]; stdin: unknown; sealed: unknown; options: unknown }[] = [];
  const entries = script.entries ?? DEFAULT_ENTRIES;
  const format = script.format ?? gnu;
  const encode = (lines: readonly string[]) => new TextEncoder().encode(lines.map(line => `${line}\n`).join(''));
  const done = (exitCode: number, stdout: Uint8Array = new Uint8Array(), stdoutTruncated = false) => ({
    exitCode,
    signal: null,
    stdout,
    stderr: new Uint8Array(),
    stdoutTruncated,
    stderrTruncated: false,
  });
  const kernel = {
    fetch: {
      request: async (url: string) => {
        requested.push(url);
        return served();
      },
    },
    spawn: {
      runBytes: async (program: string, args: readonly string[], options?: { stdin?: unknown; sealed?: unknown }) => {
        spawned.push({ program, args, stdin: options?.stdin, sealed: options?.sealed, options });
        if (args[0] === '-tzf')
          return done(
            script.listExit ?? 0,
            encode(script.names ?? entries.map(entry => entry.name)),
            script.truncatedListing,
          );
        if (args[0] === '-tvzf')
          return done(script.listExit ?? 0, encode(script.verbose ?? entries.map(format)), script.truncatedListing);
        return done(script.extractExit ?? 0, new Uint8Array(), script.extractTruncated);
      },
    },
  } as unknown as Pick<KernelPorts, 'fetch' | 'spawn'>;
  const pin: PinnedArchive = {
    url: 'https://releases.example.test/tool.tar.gz',
    bytes: body.byteLength,
    sha256: await hex(body),
  };
  const extractions = () => spawned.filter(call => call.args[0] === '-xzf');
  return { kernel, requested, spawned, pin, extractions };
}
const options = (w: Awaited<ReturnType<typeof world>>, strip?: number, limits = LIMITS) => ({
  label: 'Tool',
  pin: w.pin,
  members: ['pkg/bin/tool', 'pkg/lib'],
  destination: DESTINATION,
  limits,
  ...(strip === undefined ? {} : { strip }),
});
const served = () => new Response(body as unknown as BodyInit);
const UNPACKED = { installed: false, sentence: 'The Tool release could not be unpacked.' };

describe('the pinned-archive tree unpack any plugin can use', () => {
  test('verified bytes are listed, then only the named members are unpacked under the destination', async () => {
    const w = await world(served);
    expect(await unpackPinnedArchive(w.kernel, options(w, 1))).toEqual({ installed: true });
    expect(w.requested).toEqual([w.pin.url]);
    expect(
      w.spawned.map(call => ({ program: call.program, args: call.args, stdin: call.stdin, sealed: call.sealed })),
    ).toEqual([
      { program: 'tar', args: ['-tzf', '-', 'pkg/bin/tool', 'pkg/lib'], stdin: body, sealed: true },
      { program: 'tar', args: ['-tvzf', '-', 'pkg/bin/tool', 'pkg/lib'], stdin: body, sealed: true },
      {
        program: 'tar',
        args: ['-xzf', '-', '-C', DESTINATION, '--no-same-owner', '--strip-components=1', 'pkg/bin/tool', 'pkg/lib'],
        stdin: body,
        sealed: true,
      },
    ]);
  });

  test('no strip is asked for when none is given', async () => {
    const w = await world(served);
    await unpackPinnedArchive(w.kernel, options(w));
    expect(w.extractions()[0]?.args).not.toContainEqual(expect.stringContaining('--strip-components'));
  });

  test('a wrong hash, an overrun, a redirect or a 503 never reach tar', async () => {
    const bad: (() => Response)[] = [
      () => new Response(new TextEncoder().encode('synthetic archive bytez') as unknown as BodyInit),
      () => new Response(new TextEncoder().encode('synthetic archive bytes, and more') as unknown as BodyInit),
      () => new Response(null, { status: 302, headers: { location: '/elsewhere' } }),
      () => new Response(null, { status: 503 }),
    ];
    for (const next of bad) {
      const w = await world(next);
      expect((await unpackPinnedArchive(w.kernel, options(w))).installed).toBe(false);
      expect(w.spawned).toEqual([]);
    }
  });

  test('a tar that fails, or talks past its cap, is one plain sentence naming the plugin’s label', async () => {
    for (const script of [{ extractExit: 2 }, { extractTruncated: true }]) {
      const w = await world(served, script);
      expect(await unpackPinnedArchive(w.kernel, options(w))).toEqual(UNPACKED);
    }
  });

  test('a thrown value that is not an error still ends as a plain sentence', async () => {
    const w = await world(() => {
      throw 'offline';
    });
    expect(await unpackPinnedArchive(w.kernel, options(w))).toEqual({
      installed: false,
      sentence: 'Tool could not be downloaded: its server was not reached. Check the connection and try again.',
    });
  });
});

describe('the download ends when NOTHING arrives for a while, never after a total time', () => {
  /** A body that delivers the archive in pieces, `gap` ms apart, then stops (or goes on for ever when `silent`). */
  const pieces =
    (gap: number, silent = false): ((signal: AbortSignal) => Response) =>
    signal =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            signal.addEventListener('abort', () => controller.error(new Error('aborted')));
            for (let at = 0; at < body.byteLength; at += 6) {
              await new Promise(resolve => setTimeout(resolve, gap));
              if (signal.aborted) return;
              controller.enqueue(body.slice(at, at + 6));
            }
            if (!silent) controller.close();
          },
        }) as unknown as BodyInit,
      );
  const withSignal = async (make: (signal: AbortSignal) => Response, idleMs: number) => {
    const w = await world(served);
    let aborted = false;
    const kernel = {
      ...w.kernel,
      clock: {
        after: (delay: number, fn: () => void) => {
          const timer = setTimeout(fn, delay);
          return () => clearTimeout(timer);
        },
      },
      fetch: {
        request: async (_url: string, init?: RequestInit) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
          });
          return make(init?.signal as AbortSignal);
        },
      },
    } as unknown as Pick<KernelPorts, 'fetch' | 'spawn' | 'clock'>;
    return { outcome: await unpackPinnedArchive(kernel, { ...options(w, 1), idleMs }), aborted: () => aborted, w };
  };

  test('a download that goes quiet is really aborted, with one sentence, and tar is never started', async () => {
    const run = await withSignal(pieces(5, true), 40);
    expect(run.outcome).toEqual({
      installed: false,
      sentence:
        'Tool could not be installed because the download stopped: nothing arrived for 0 seconds, so it was ended.',
    });
    expect(run.aborted()).toBe(true);
    expect(run.w.spawned).toEqual([]);
  });

  test('a slow download that keeps delivering is never cut, whatever its total time', async () => {
    const run = await withSignal(pieces(15), 40);
    expect(run.outcome).toEqual({ installed: true });
    expect(run.aborted()).toBe(false);
  });
});

describe('what the tree unpack refuses BEFORE any byte is extracted (review finding 3)', () => {
  const refused: [string, Script][] = [
    ['a symlink', { entries: [file('pkg/lib/a.js'), { type: 'l', name: 'pkg/lib/link' }] }],
    ['a hard link', { entries: [file('pkg/lib/a.js'), { type: 'h', name: 'pkg/lib/hard' }] }],
    ['a character device', { entries: [{ type: 'c', name: 'pkg/lib/null' }] }],
    ['a block device', { entries: [{ type: 'b', name: 'pkg/lib/disk' }] }],
    ['a fifo', { entries: [{ type: 'p', name: 'pkg/lib/pipe' }] }],
    ['an absolute name', { entries: [file('/etc/cron.d/evil')] }],
    ['an absolute name that names a member', { entries: [file('/pkg/lib/a.js')] }],
    ['a name that climbs out with a leading ..', { entries: [file('../pkg/lib/a.js')] }],
    ['a name that climbs out in the middle', { entries: [file('pkg/lib/../../evil')] }],
    ['a name that ends in ..', { entries: [folder('pkg/lib/..')] }],
    ['a name outside the requested members', { entries: [file('pkg/lib/a.js'), file('other/thing')] }],
    ['a name that only shares a member’s spelling', { entries: [file('pkg/library/a.js')] }],
    ['one member over the per-member cap', { entries: [file('pkg/bin/tool', 6_001)] }],
    ['members that together pass the total cap', { entries: [file('pkg/bin/tool', 5_000), file('pkg/lib/a', 5_001)] }],
    ['a listing that is cut off', { truncatedListing: true }],
    ['a listing that fails', { listExit: 2 }],
    [
      'an entry the verbose listing does not match',
      { verbose: ['-rwxr-xr-x user/group 5 2026-01-01 00:00 pkg/lib/other'] },
    ],
    ['a verbose listing of another length', { verbose: [] }],
    [
      'a size that cannot be read',
      { verbose: ['-rwxr-xr-x user/group big 2026-01-01 00:00 pkg/lib/a.js'], entries: [file('pkg/lib/a.js')] },
    ],
    [
      'a bsdtar line with a size that cannot be read',
      { format: () => '-rwxr-xr-x  1 501 20 huge Jan  1 00:00 pkg/lib/a.js', entries: [file('pkg/lib/a.js')] },
    ],
    ['an empty line for a name', { names: [''], verbose: ['-rwxr-xr-x user/group 1 2026-01-01 00:00 '] }],
  ];
  test.each(refused)('%s is refused in one sentence and tar never extracts', async (_name, script) => {
    const w = await world(served, script);
    expect(await unpackPinnedArchive(w.kernel, options(w, 1))).toEqual(UNPACKED);
    expect(w.extractions()).toEqual([]);
  });

  test('every refusal is the same under bsdtar’s listing format', async () => {
    for (const [, script] of refused.slice(0, 15)) {
      if (script.truncatedListing === true || script.listExit !== undefined) continue;
      const w = await world(served, { ...script, format: bsd });
      expect(await unpackPinnedArchive(w.kernel, options(w, 1))).toEqual(UNPACKED);
      expect(w.extractions()).toEqual([]);
    }
  });

  test('regular files and folders inside the members, in either listing format, up to the caps, are extracted', async () => {
    for (const format of [gnu, bsd]) {
      const w = await world(served, {
        format,
        entries: [
          folder('pkg/lib'),
          file('pkg/lib/a.js', 4_000),
          file('pkg/lib/b.js', 1_000),
          file('pkg/bin/tool', 5_000),
        ],
      });
      expect(await unpackPinnedArchive(w.kernel, options(w, 1))).toEqual({ installed: true });
      expect(w.extractions()).toHaveLength(1);
    }
  });

  test('a file whose name holds spaces and a folder named as a member itself are read correctly', async () => {
    const w = await world(served, { entries: [file('pkg/lib/two  spaces.js', 7), file('pkg/bin/tool', 7)] });
    expect(await unpackPinnedArchive(w.kernel, options(w))).toEqual({ installed: true });
  });

  test('the caps the caller passes are the caps enforced', async () => {
    const entries = [file('pkg/bin/tool', 500)];
    const tight = await world(served, { entries });
    expect(await unpackPinnedArchive(tight.kernel, options(tight, 1, { totalBytes: 499, memberBytes: 499 }))).toEqual(
      UNPACKED,
    );
    const exact = await world(served, { entries });
    expect(await unpackPinnedArchive(exact.kernel, options(exact, 1, { totalBytes: 500, memberBytes: 500 }))).toEqual({
      installed: true,
    });
  });
});
