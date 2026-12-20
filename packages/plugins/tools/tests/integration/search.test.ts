/** The search's two adapters: the channel's own files (a stand-in fetch, real brotli) and the kept copy (a stand-in state). */
import { describe, expect, test } from 'bun:test';
import { brotliCompressSync } from 'node:zlib';
import type { StateFileDef } from '@ferretry/kernel/contract';
import { ChannelPackageList } from '../../daemon/adapters/channel-package-list.ts';
import { StatePackageList } from '../../daemon/adapters/state-package-list.ts';

const PIN = 'c'.repeat(40);

function channel(files: Record<string, Response | Error>) {
  const asked: string[] = [];
  const cancelled: string[] = [];
  const port = new ChannelPackageList(
    {
      request: async (url: string | URL) => {
        asked.push(String(url));
        const answer = files[String(url).split('/').pop() as string];
        if (answer === undefined || answer instanceof Error) throw answer ?? new Error('no such file');
        return answer;
      },
    },
    {
      after: (_delay: unknown, run: () => void) => {
        void run;
        return () => void cancelled.push('cancelled');
      },
    } as never,
  );
  return { port, asked, cancelled };
}

describe('the channel', () => {
  test('the pin is the channel revision and the list is brotli JSON from the same host', async () => {
    const list = { packages: { jq: { version: '1' } } };
    const { port, asked, cancelled } = channel({
      'git-revision': new Response(`${PIN}\n`),
      'packages.json.br': new Response(brotliCompressSync(Buffer.from(JSON.stringify(list)))),
    });
    expect(await port.pin()).toBe(PIN);
    expect(await port.list()).toEqual(list);
    expect(asked).toEqual([
      'https://channels.nixos.org/nixos-unstable/git-revision',
      'https://channels.nixos.org/nixos-unstable/packages.json.br',
    ]);
    expect(cancelled).toHaveLength(2);
  });

  test('a revision that is not one, an error status, a file too large and a broken one all throw', async () => {
    await expect(channel({ 'git-revision': new Response('not a revision') }).port.pin()).rejects.toThrow(
      'git revision',
    );
    await expect(channel({ 'git-revision': new Response('', { status: 503 }) }).port.pin()).rejects.toThrow('503');
    await expect(channel({ 'git-revision': new Response('x'.repeat(2000)) }).port.pin()).rejects.toThrow('larger');
    await expect(channel({ 'packages.json.br': new Response('not brotli') }).port.list()).rejects.toThrow();
    await expect(channel({ 'git-revision': new Error('offline') }).port.pin()).rejects.toThrow('offline');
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
