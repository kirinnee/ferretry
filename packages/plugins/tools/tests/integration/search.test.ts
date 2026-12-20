/** The search's two adapters: the channel's own files (a stand-in fetch, real brotli) and the kept copy (a stand-in state). */
import { describe, expect, test } from 'bun:test';
import { brotliCompressSync } from 'node:zlib';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { restrictFetch } from '../../../../core/kernel/host/permissions.ts';
import manifest from '../../manifest.ts';
import { ChannelPackageList } from '../../daemon/adapters/channel-package-list.ts';
import { StatePackageList } from '../../daemon/adapters/state-package-list.ts';

const PIN = 'c'.repeat(40);
const CHANNEL = 'https://channels.nixos.org/nixos-unstable/git-revision';
const RELEASE = 'https://releases.nixos.org/nixos/unstable/nixos-27.05pre1143916.23bf3288d87f/';
const redirect = (location = RELEASE + 'git-revision') => new Response(null, { status: 302, headers: { location } });

function channel(files: Record<string, Response | Error>, resolution: Response = redirect()) {
  const asked: string[] = [];
  const cancelled: string[] = [];
  const deadlines: (() => void)[] = [];
  const port = new ChannelPackageList(
    restrictFetch('tools', manifest.permissions.network, {
      request: async (url, init) => {
        asked.push(String(url));
        expect(init?.redirect).toBe('manual');
        const answer = String(url) === CHANNEL ? resolution : files[String(url).split('/').pop() as string];
        if (answer === undefined || answer instanceof Error) throw answer ?? new Error('no such file');
        init?.signal?.addEventListener('abort', () => void answer.body?.cancel().catch(() => undefined));
        return answer;
      },
    }),
    {
      after: (_delay: unknown, run: () => void) => {
        deadlines.push(run);
        return () => void cancelled.push('cancelled');
      },
    } as never,
  );
  return { port, asked, cancelled, deadlines };
}

describe('the channel', () => {
  test('scoped manual redirects resolve once and both files use the SAME immutable release', async () => {
    const list = { packages: { jq: { version: '1' } } };
    const { port, asked, cancelled } = channel({
      'git-revision': new Response(`${PIN}\n`),
      'packages.json.br': new Response(brotliCompressSync(Buffer.from(JSON.stringify(list)))),
    });
    expect(await port.pin()).toBe(PIN);
    expect(await port.list()).toEqual(list);
    expect(asked).toEqual([CHANNEL, RELEASE + 'git-revision', RELEASE + 'packages.json.br']);
    expect(cancelled).toHaveLength(3);
    expect(manifest.permissions.network).toEqual(['channels.nixos.org', 'releases.nixos.org']);
  });

  test('a revision that is not one, error status, null body, oversized body and network error all throw', async () => {
    await expect(channel({ 'git-revision': new Response('not a revision') }).port.pin()).rejects.toThrow(
      'git revision',
    );
    await expect(channel({ 'git-revision': new Response('', { status: 503 }) }).port.pin()).rejects.toThrow('503');
    await expect(channel({ 'git-revision': new Response(null) }).port.pin()).rejects.toThrow('no body');
    await expect(channel({ 'git-revision': new Response('x'.repeat(2000)) }).port.pin()).rejects.toThrow('larger');
    await expect(channel({ 'git-revision': new Error('offline') }).port.pin()).rejects.toThrow('offline');
  });

  test('Fetch already decoded the live channel HTTP Content-Encoding: br; the body is JSON, not brotli again', async () => {
    // Arrange: Fetch retains the encoding header after decoding the transport body.
    const list = { packages: { jq: { version: '1' } } };
    const { port } = channel({
      'git-revision': new Response(PIN),
      'packages.json.br': new Response(JSON.stringify(list), { headers: { 'content-encoding': 'br' } }),
    });
    // Act / Assert
    await port.pin();
    expect(await port.list()).toEqual(list);
  });

  test('the channel must redirect to an official versioned release, with no credentials, query or fragment', async () => {
    for (const response of [
      new Response(PIN),
      new Response(null, { status: 302 }),
      ...[
        'https://example.com/git-revision',
        'http://releases.nixos.org/nixos/unstable/nixos-27.05pre1.abcdef123/git-revision',
        RELEASE + 'packages.json.br',
        'https://releases.nixos.org/nixos/unstable/latest/git-revision',
        RELEASE + 'git-revision?mutable=1',
        RELEASE + 'git-revision#part',
        RELEASE.replace('https://', 'https://someone@') + 'git-revision',
        RELEASE.replace('https://', 'https://:fake-password@') + 'git-revision',
        'not a URL',
      ].map(location => redirect(location)),
    ]) {
      const { port, asked } = channel({}, response);
      await expect(port.pin()).rejects.toThrow();
      expect(asked).toEqual([CHANNEL]);
    }
  });

  test('a second redirect from the release host is refused', async () => {
    const { port, asked } = channel({ 'git-revision': redirect('https://example.com/git-revision') });
    await expect(port.pin()).rejects.toThrow('302');
    expect(asked).toEqual([CHANNEL, RELEASE + 'git-revision']);
  });

  test('the list requires a successful revision and malformed brotli or JSON is refused', async () => {
    await expect(channel({}).port.list()).rejects.toThrow('revision');
    for (const bytes of [Buffer.from('not brotli'), brotliCompressSync(Buffer.from('{not JSON'))]) {
      const { port } = channel({ 'git-revision': new Response(PIN), 'packages.json.br': new Response(bytes) });
      await port.pin();
      await expect(port.list()).rejects.toThrow();
    }
  });

  test('the revision cap cancels a chunked body before reading it all, without a content length', async () => {
    let reads = 0;
    let stopped = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          reads += 1;
          controller.enqueue(new Uint8Array(600));
        },
        cancel() {
          stopped = true;
        },
      },
      { highWaterMark: 0 },
    );
    const { port } = channel({ 'git-revision': new Response(stream) });
    await expect(port.pin()).rejects.toThrow('larger');
    expect(reads).toBe(2);
    expect(stopped).toBe(true);
  });

  test('the packed-list cap cancels before consuming the remaining body', async () => {
    let reads = 0;
    let stopped = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          reads += 1;
          controller.enqueue(new Uint8Array(33 * 1024 * 1024));
        },
        cancel() {
          stopped = true;
        },
      },
      { highWaterMark: 0 },
    );
    const { port } = channel({ 'git-revision': new Response(PIN), 'packages.json.br': new Response(stream) });
    await port.pin();
    await expect(port.list()).rejects.toThrow('larger');
    expect(reads).toBe(2);
    expect(stopped).toBe(true);
  });

  test('the deadline stays armed through the body, and abort cancels its read', async () => {
    let reading!: () => void;
    const began = new Promise<void>(resolve => {
      reading = resolve;
    });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let signal: AbortSignal | undefined | null;
    let cancelled = 0;
    const subject = new ChannelPackageList(
      {
        request: async (url, init) => {
          if (String(url) === CHANNEL) return redirect();
          signal = init?.signal;
          signal?.addEventListener('abort', () => controller.error(new Error('body deadline')));
          return new Response(
            new ReadableStream<Uint8Array>(
              {
                start(value) {
                  controller = value;
                },
                pull() {
                  reading();
                },
              },
              { highWaterMark: 0 },
            ),
          );
        },
      },
      {
        after: (_delay: unknown, run: () => void) => {
          deadline = run;
          return () => {
            cancelled += 1;
          };
        },
      } as never,
    );
    let deadline!: () => void;
    const result = subject.pin();
    await began;
    expect(cancelled).toBe(1); // Only the redirect deadline was cleared; the body deadline is still armed.
    expect(signal?.aborted).toBe(false);
    deadline();
    await expect(result).rejects.toThrow('body deadline');
    expect(signal?.aborted).toBe(true);
    expect(cancelled).toBe(2);
  });
});

function memoryState() {
  const files = new Map<string, unknown>();
  const name = (def: StateFileDef, file: string) => `${def.name}/${file}`;
  return {
    files,
    port: {
      read: async (def: StateFileDef, file?: string) => ({
        ok: true as const,
        value: files.get(name(def, file as string)),
      }),
      write: async (def: StateFileDef, value: string, file?: string) =>
        void files.set(name(def, file as string), value),
      remove: async (def: StateFileDef, file?: string) => void files.delete(name(def, file as string)),
      list: async (def: StateFileDef) =>
        [...files.keys()].filter(path => path.startsWith(`${def.name}/`)).map(path => path.split('/')[1] as string),
    },
  };
}

describe('the kept copy', () => {
  test('one list is kept: it reads back, and a newer pin replaces it', async () => {
    const state = memoryState();
    const store = new StatePackageList(state.port as never);
    expect(await store.held()).toBeUndefined();
    await store.write(PIN, [{ attr: 'jq', version: '1' }]);
    expect(await store.read(PIN)).toEqual([{ attr: 'jq', version: '1' }]);
    expect(await store.held()).toBe(PIN);
    const next = 'd'.repeat(40);
    await store.write(next, [{ attr: 'jql' }]);
    expect([...state.files.keys()]).toEqual([`search/${next}.json`]);
    expect(await store.held()).toBe(next);
  });

  test('what is not a list this version reads is no copy', async () => {
    const state = memoryState();
    const store = new StatePackageList(state.port as never);
    expect(await store.read('../escape')).toBeUndefined();
    expect(await store.read(PIN)).toBeUndefined();
    state.files.set(`search/${PIN}.json`, new TextEncoder().encode(JSON.stringify([{ attr: 'bytes' }])));
    expect(await store.read(PIN)).toEqual([{ attr: 'bytes' }]);
    state.files.set(`search/${PIN}.json`, '{not json');
    expect(await store.read(PIN)).toBeUndefined();
    state.files.set(`search/${PIN}.json`, JSON.stringify([{ nope: 1 }]));
    expect(await store.read(PIN)).toBeUndefined();
    state.files.set(`search/${PIN}.json`, 42);
    expect(await store.read(PIN)).toBeUndefined();
    const damaged = new StatePackageList({
      read: async () => ({ ok: false }),
    } as never);
    expect(await damaged.read(PIN)).toBeUndefined();
    const failing = new StatePackageList({ read: async () => Promise.reject(new Error('io')) } as never);
    expect(await failing.read(PIN)).toBeUndefined();
  });

  test('only a pin-named file counts as held', async () => {
    const state = memoryState();
    state.files.set('search/readme.txt', 'x');
    expect(await new StatePackageList(state.port as never).held()).toBeUndefined();
  });
});
