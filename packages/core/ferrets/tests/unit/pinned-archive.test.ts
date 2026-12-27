import { describe, expect, test } from 'bun:test';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { installPinnedArchive, type PinnedArchive } from '../../contract/index.ts';

const body = new TextEncoder().encode('synthetic archive bytes');
const DESTINATION = '/downloads/tool/1.0/bin/tool' as FencedPath;
const hex = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** What the stubbed `tar` answers to the one-entry listing, and what the publish stub does. */
interface Scripted {
  tarExit?: number;
  listing?: string;
  listExit?: number;
  listTruncated?: boolean;
  publish?:
    | 'ok'
    | 'throws-unchanged'
    | 'throws-replaced'
    | 'throws-unreadable'
    | 'throws-wrong-mode'
    | 'throws-unstattable';
}

async function world(served: () => Response, script: Scripted | number = {}) {
  const {
    tarExit = 0,
    listing = '-rwxr-xr-x 0/0 11 2026-01-01 00:00 bin/tool\n',
    listExit = 0,
    listTruncated = false,
    publish = 'ok',
  } = typeof script === 'number' ? { tarExit: script } : script;
  const modes = new Map<string, number>([[DESTINATION, 0o700]]);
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
          if (publish === 'throws-unchanged') throw new Error('disk full');
          files.set(path, bytes);
          if (publish === 'throws-wrong-mode') modes.set(path, 0o600);
          if (publish !== 'ok') throw new Error('EIO on the folder sync');
          return { outcome: 'published' };
        },
        stat: async (path: string) => {
          if (publish === 'throws-unstattable') throw new Error('EIO');
          return files.has(path) ? { mode: 0o100000 | (modes.get(path) ?? 0o700) } : undefined;
        },
        readBytes: async (path: string) => {
          if (publish === 'throws-unreadable') throw new Error('EIO');
          return files.get(path);
        },
      }),
    },
    spawn: {
      runBytes: async (_program: string, args: readonly string[], options?: { stdin?: unknown }) => {
        tar.push({ args, stdin: options?.stdin });
        if (args[0] === '-tvzf')
          return {
            exitCode: listExit,
            signal: null,
            stdout: new TextEncoder().encode(listing),
            stderr: new Uint8Array(),
            stdoutTruncated: listTruncated,
            stderrTruncated: false,
          };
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
    expect(w.tar).toEqual([
      { args: ['-tvzf', '-', 'bin/tool'], stdin: body },
      { args: ['-xzOf', '-', 'bin/tool'], stdin: body },
    ]);
    expect(text(w.files.get(DESTINATION))).toBe('new program');
  });
  test('a line that breaks, before or in the middle, is said in our own words, never the runtime’s, and nothing is written', async () => {
    const raw = 'ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true`';
    const broken = await world(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: controller => controller.enqueue(body.slice(0, 7)),
            pull: controller => controller.error(new Error(raw)),
          }),
        ),
    );
    expect(await installPinnedArchive(broken.kernel, options(broken))).toEqual({
      installed: false,
      sentence: 'Tool could not be installed: the connection broke off during the download. Try again.',
    });
    const away = await world(() => {
      throw new Error(raw);
    });
    expect(await installPinnedArchive(away.kernel, options(away))).toEqual({
      installed: false,
      sentence: 'Tool could not be downloaded: its server was not reached. Check the connection and try again.',
    });
    for (const w of [broken, away]) expect(text(w.files.get(DESTINATION))).toBe('existing');
  });
  test('tells how far the download is after every chunk (received, then the total the pin names), and a throwing listener never stops the install', async () => {
    const parts = [body.slice(0, 7), body.slice(7, 15), body.slice(15)];
    const stream = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      );
    const told: [number, number][] = [];
    const w = await world(stream);
    expect(
      await installPinnedArchive(w.kernel, {
        ...options(w),
        onBytes: (received, total) => void told.push([received, total]),
      }),
    ).toEqual({ installed: true });
    expect(told).toEqual([
      [7, body.byteLength],
      [15, body.byteLength],
      [body.byteLength, body.byteLength],
    ]);
    const w2 = await world(stream);
    expect(
      await installPinnedArchive(w2.kernel, {
        ...options(w2),
        onBytes: () => {
          throw new Error('a surface that cannot show the number');
        },
      }),
    ).toEqual({ installed: true });
  });
  describe('one redirect to a host the pin names', () => {
    const LANDS_ON = ['files.example.test'];
    const SIGNED = 'https://files.example.test/tool?signature=a-signed-address';
    const hop = (location: string) => new Response(null, { status: 302, headers: { location } });
    const run = async (answers: readonly (() => Response)[], landsOn: readonly string[] | undefined = LANDS_ON) => {
      let at = 0;
      const w = await world(() => (answers[at++] ?? (() => new Response(null, { status: 500 })))());
      const done = await installPinnedArchive(w.kernel, {
        ...options(w),
        pin: { ...w.pin, ...(landsOn === undefined ? {} : { landsOn }) },
      });
      return { w, done, asked: w.requested.map(String) };
    };
    const good = () => new Response(body as unknown as BodyInit);

    test('is followed once, and the size and the sum still decide', async () => {
      const { w, done, asked } = await run([() => hop(SIGNED), good]);
      expect(done).toEqual({ installed: true });
      expect(asked).toEqual([w.pin.url, SIGNED]);
      const wrong = await run([
        () => hop(SIGNED),
        () => new Response(new TextEncoder().encode('synthetic archive bytez') as unknown as BodyInit),
      ]);
      expect(wrong.done).toEqual({ installed: false, sentence: expect.stringContaining('thrown away') });
      expect(text(wrong.w.files.get(DESTINATION))).toBe('existing');
    });

    test('a second hop is refused, and its address is asked by nobody', async () => {
      const { w, done, asked } = await run([() => hop(SIGNED), () => hop(SIGNED), good]);
      expect(done).toEqual({ installed: false, sentence: expect.stringContaining('redirected away') });
      expect(asked).toEqual([w.pin.url, SIGNED]);
      expect(w.tar).toEqual([]);
    });

    test.each([
      ['plain http', 'http://files.example.test/tool'],
      ['another host', 'https://elsewhere.example.test/tool'],
      ['a host that only ends alike', 'https://evil-files.example.test/tool'],
      ['a host that only begins alike', 'https://files.example.test.evil.test/tool'],
      ['another port', 'https://files.example.test:8443/tool'],
      ['a name and a password in it', 'https://someone:word@files.example.test/tool'],
      ['a relative address', '/tool'],
      ['no address', ''],
    ])('%s is refused before it is asked', async (_name, location) => {
      const { w, done, asked } = await run([() => hop(location), good]);
      expect(done).toEqual({ installed: false, sentence: expect.stringContaining('redirected away') });
      expect(asked).toEqual([w.pin.url]);
      expect(text(w.files.get(DESTINATION))).toBe('existing');
    });

    test('without the option every redirect is refused, as for every other program', async () => {
      const { w, done, asked } = await run([() => hop(SIGNED), good], []);
      expect(done.installed).toBe(false);
      expect(asked).toEqual([w.pin.url]);
    });

    test('the second address can be a signed one: no sentence carries it, a failed connection included', async () => {
      const { done } = await run([
        () => hop(SIGNED),
        () => {
          throw new Error(`could not connect to ${SIGNED}`);
        },
      ]);
      expect(done).toEqual({
        installed: false,
        sentence: 'Tool could not be downloaded: the server that holds the file was not reached.',
      });
    });
  });

  test('a bare program (the download is the program itself) never meets tar', async () => {
    const w = await world(() => new Response(body as unknown as BodyInit));
    const pin = { ...w.pin, bare: true as const };
    expect(await installPinnedArchive(w.kernel, { ...options(w), pin })).toEqual({ installed: true });
    expect(w.tar).toEqual([]);
    expect(text(w.files.get(DESTINATION))).toBe('synthetic archive bytes');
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
  test('a listing that is not exactly one regular file at the exact path is refused before anything is extracted or published', async () => {
    const refused = [
      { listing: 'drwxr-xr-x 0/0 0 2026-01-01 00:00 bin/tool/\n' },
      { listing: 'lrwxrwxrwx 0/0 0 2026-01-01 00:00 bin/tool -> /etc/passwd\n' },
      { listing: 'hrwxr-xr-x 0/0 0 2026-01-01 00:00 bin/tool link to bin/other\n' },
      { listing: '-rw-r--r-- 0/0 3 2026-01-01 00:00 bin/tool/child\n' },
      { listing: '-rw-r--r-- 0/0 3 2026-01-01 00:00 bin/tool\n-rw-r--r-- 0/0 3 2026-01-01 00:00 bin/tool\n' },
      { listing: '' },
      { listExit: 2 },
      { listTruncated: true },
    ];
    for (const script of refused) {
      const w = await world(() => new Response(body as unknown as BodyInit), script);
      expect(await installPinnedArchive(w.kernel, options(w))).toEqual({
        installed: false,
        sentence: 'The Tool release could not be unpacked.',
      });
      expect(w.tar.map(call => call.args[0])).toEqual(['-tvzf']);
      expect(text(w.files.get(DESTINATION))).toBe('existing');
    }
  });
  test('a publish that throws is a failure while the old file stands, and an install once the rename has put the new bytes there', async () => {
    const unchanged = await world(() => new Response(body as unknown as BodyInit), { publish: 'throws-unchanged' });
    expect(await installPinnedArchive(unchanged.kernel, options(unchanged))).toEqual({
      installed: false,
      sentence: 'disk full',
    });
    expect(text(unchanged.files.get(DESTINATION))).toBe('existing');
    const replaced = await world(() => new Response(body as unknown as BodyInit), { publish: 'throws-replaced' });
    expect(await installPinnedArchive(replaced.kernel, options(replaced))).toEqual({ installed: true });
    expect(text(replaced.files.get(DESTINATION))).toBe('new program');
    const notExecutable = await world(() => new Response(body as unknown as BodyInit), {
      publish: 'throws-wrong-mode',
    });
    expect(await installPinnedArchive(notExecutable.kernel, options(notExecutable))).toEqual({
      installed: false,
      sentence: 'EIO on the folder sync',
    });
    const unstattable = await world(() => new Response(body as unknown as BodyInit), { publish: 'throws-unstattable' });
    expect(await installPinnedArchive(unstattable.kernel, options(unstattable))).toEqual({
      installed: false,
      sentence: 'EIO on the folder sync',
    });
    const unreadable = await world(() => new Response(body as unknown as BodyInit), { publish: 'throws-unreadable' });
    expect(await installPinnedArchive(unreadable.kernel, options(unreadable))).toEqual({
      installed: false,
      sentence: 'EIO on the folder sync',
    });
  });
});
