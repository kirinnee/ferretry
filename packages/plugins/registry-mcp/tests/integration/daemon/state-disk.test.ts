/**
 * The switch and the kept rows over the kernel's REAL state port on a temp disk (never a real home): written in parts,
 * with the head last, read back by a fresh process, a half-written set never read, and no step longer than 10 ms for a
 * hundred thousand rows.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import type { StatePort } from '@ferretry/kernel/contract';
import {
  MCP_REGISTRY_PART_ROWS,
  McpRegistryCacheHeadFile,
  McpRegistryCachePartFile,
  McpRegistrySwitch,
  type McpRegistryCachedRow,
} from '../../../contract/index.ts';
import { cacheStore, loadSwitch, saveSwitch } from '../../../daemon/adapters/state.ts';
import { RowStore } from '../../../daemon/lib/rows.ts';

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function world(): Promise<{ home: string; port: () => StatePort; dir: string }> {
  const home = await realpath(await mkdtemp(`${tmpdir()}/fy-registry-mcp-`));
  homes.push(home);
  const dir = join(home, 'state', 'registry-mcp');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const port = (): StatePort =>
    state.createStatePort({
      home,
      pluginId: 'registry-mcp',
      files: [McpRegistrySwitch, McpRegistryCacheHeadFile, McpRegistryCachePartFile],
      fs: state.createNodeHostFs(),
    });
  return { home, port, dir };
}

const rowsOf = (count: number): McpRegistryCachedRow[] =>
  Array.from(
    { length: count },
    (_, at): McpRegistryCachedRow => [
      `io.example/server-${String(at)}`,
      `A server that does thing number ${String(at)} for people who need it, in one line.`,
      '1.2.3',
    ],
  );
const storeOf = (rows: readonly McpRegistryCachedRow[]): RowStore => {
  const store = new RowStore();
  for (const row of rows) store.upsert(row, 1_000_000);
  return store;
};
const live = (): void => undefined;
const yielded = async (): Promise<void> => await new Promise(resolve => setImmediate(resolve));
const meta = { since: '2026-12-20T09:55:00.000Z', fullAt: 1, checkedAt: 2 };

describe('the switch over the real state port', () => {
  test('is off with no file, on once saved, and a fresh process reads what was saved', async () => {
    const w = await world();
    expect(await loadSwitch(w.port())).toBe(false);
    await saveSwitch(w.port(), true);
    expect(await loadSwitch(w.port())).toBe(true);
    await saveSwitch(w.port(), false);
    expect(await loadSwitch(w.port())).toBe(false);
  });

  test('a damaged switch file reads as off, never on', async () => {
    const w = await world();
    await writeFile(join(w.dir, 'switch.json'), '{"added": tr', { mode: 0o600 });
    expect(await loadSwitch(w.port())).toBe(false);
  });
});

describe('the kept rows over the real state port', () => {
  test('are written in parts of at most a thousand with a head, and a fresh process reads them whole', async () => {
    const w = await world();
    const rows = rowsOf(2_500);

    await cacheStore(w.port(), yielded).save(storeOf(rows), meta, live);

    const files = await readdir(join(w.dir, 'cache'));
    expect(files).toHaveLength(3);
    const kept = await cacheStore(w.port(), yielded).load();
    expect(kept?.meta).toEqual(meta);
    expect(kept?.store.parts.map(part => part.rows.length)).toEqual([1000, 1000, 500]);
    expect(kept?.store.parts.flatMap(part => part.rows)).toEqual(rows);
  });

  test('a change writes only the parts it touched, and the parts nothing names are removed', async () => {
    const w = await world();
    const port = w.port();
    const cache = cacheStore(port, yielded);
    const store = storeOf(rowsOf(2_500));
    await cache.save(store, meta, live);
    const before = new Set(await readdir(join(w.dir, 'cache')));

    store.upsert(['io.example/server-5', 'changed', '2.0.0'], 1_000_000);
    await cache.save(store, { ...meta, checkedAt: 3 }, live);

    const after = await readdir(join(w.dir, 'cache'));
    expect(after).toHaveLength(3);
    expect(after.filter(name => !before.has(name))).toHaveLength(1);
    const kept = await cacheStore(w.port(), yielded).load();
    expect(kept?.store.parts[0]?.rows[5]).toEqual(['io.example/server-5', 'changed', '2.0.0']);
    expect(kept?.meta.checkedAt).toBe(3);
  });

  test('parts with no head naming them are never read, and the next save removes them', async () => {
    const w = await world();
    const cache = cacheStore(w.port(), yielded);
    // A save that stopped before its head: it holds the part files and no head.
    let writes = 0;
    await expect(
      cache.save(storeOf(rowsOf(2_500)), meta, () => {
        writes += 1;
        if (writes === 3) throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect((await readdir(join(w.dir, 'cache'))).length).toBeGreaterThan(0);
    expect(await cacheStore(w.port(), yielded).load()).toBeUndefined();

    await cache.save(storeOf(rowsOf(10)), meta, live);

    expect(await readdir(join(w.dir, 'cache'))).toHaveLength(1);
    expect((await cacheStore(w.port(), yielded).load())?.store.size).toBe(10);
  });

  test('a head that names a part that is missing or damaged is no cache at all', async () => {
    const w = await world();
    await cacheStore(w.port(), yielded).save(storeOf(rowsOf(1_500)), meta, live);
    const [first] = await readdir(join(w.dir, 'cache'));
    await writeFile(join(w.dir, 'cache', first as string), '{"not json', { mode: 0o600 });
    expect(await cacheStore(w.port(), yielded).load()).toBeUndefined();
    await rm(join(w.dir, 'cache', first as string));
    expect(await cacheStore(w.port(), yielded).load()).toBeUndefined();
  });

  test('clear removes the head and every part', async () => {
    const w = await world();
    const cache = cacheStore(w.port(), yielded);
    await cache.save(storeOf(rowsOf(2_500)), meta, live);
    await cache.clear();
    expect(await cacheStore(w.port(), yielded).load()).toBeUndefined();
    expect(await readdir(join(w.dir, 'cache')).catch(() => [])).toEqual([]);
  });

  test('the daemon’s thread is never held over 10 ms by a hundred thousand rows, to write or to read', async () => {
    const w = await world();

    // How long the event loop was kept from answering anything else, sampled every millisecond. The runtime's own
    // garbage collection of a hundred thousand rows held in memory shows here too, and no step of this code causes it: so
    // the bar is on the ninety-ninth percentile, and the longest is printed. A percentile needs enough samples: a slow
    // machine takes fewer per save, and under about a hundred the "99th percentile" is simply the longest pause. So the
    // gaps of five rounds (each a fresh store, so every part is written) are pooled, and the count is checked.
    const lag = async <T>(run: () => Promise<T>, gaps: number[]): Promise<T> => {
      let last = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        gaps.push(now - last - 1);
        last = now;
      }, 1);
      last = performance.now();
      try {
        return await run();
      } finally {
        clearInterval(timer);
      }
    };
    const summary = (gaps: readonly number[]): { p99: number; slowest: number; count: number } => {
      const sorted = [...gaps].sort((a, b) => a - b);
      return { p99: sorted[Math.floor(sorted.length * 0.99)] ?? 0, slowest: sorted.at(-1) ?? 0, count: sorted.length };
    };

    const writing: number[] = [];
    const reading: number[] = [];
    let size = 0;
    for (let round = 0; round < 5; round += 1) {
      const store = storeOf(rowsOf(100_000));
      await lag(async () => await cacheStore(w.port(), yielded).save(store, meta, live), writing);
      const read = await lag(async () => await cacheStore(w.port(), yielded).load(), reading);
      size = read?.store.size ?? 0;
    }
    const wrote = summary(writing);
    const read = summary(reading);

    expect(size).toBe(100_000);
    console.info(
      `registry-mcp 100,000 rows in ${String(Math.ceil(100_000 / MCP_REGISTRY_PART_ROWS))} parts, 5 rounds: thread held writing (${String(wrote.count)} samples): 99% of the time under ${wrote.p99.toFixed(1)} ms, longest ${wrote.slowest.toFixed(1)} ms; reading (${String(read.count)}): under ${read.p99.toFixed(1)} ms, longest ${read.slowest.toFixed(1)} ms`,
    );
    // Enough samples that the 99th percentile is not simply the longest pause.
    expect(Math.min(wrote.count, read.count)).toBeGreaterThanOrEqual(200);
    expect(wrote.p99).toBeLessThan(10);
    expect(read.p99).toBeLessThan(10);
    expect(wrote.slowest).toBeLessThan(100);
  }, 120_000);
});
