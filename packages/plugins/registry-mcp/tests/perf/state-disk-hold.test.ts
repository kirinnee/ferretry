/**
 * PERF TIER: a hundred thousand kept rows are written and read back, one part at a time, without holding the daemon's
 * thread over 10 ms. Measured with the shared gap helper (`@ferretry/std/testing/gaps`): every gap between 1 ms ticks
 * on the slice clock (wall time minus the time the thread waited for a CPU), judged by the tier's rule (p90 at or under
 * the budget, no gap over ten times it). The correctness of the same writes and reads is the integration test
 * `../integration/daemon/state-disk.test.ts`.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import type { StatePort } from '@ferretry/kernel/contract';
import { describeGaps, gapsOf, holdProblems } from '@ferretry/std/testing/gaps';
import {
  MCP_REGISTRY_PART_ROWS,
  McpRegistryCacheHeadFile,
  McpRegistryCachePartFile,
  McpRegistrySwitch,
  type McpRegistryCachedRow,
} from '../../contract/index.ts';
import { cacheStore } from '../../daemon/adapters/state.ts';
import { RowStore } from '../../daemon/lib/rows.ts';

const BUDGET_MS = 10;
const ROWS = 100_000;

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

async function statePort(): Promise<StatePort> {
  const home = await realpath(await mkdtemp(`${tmpdir()}/fy-registry-mcp-perf-`));
  homes.push(home);
  await mkdir(join(home, 'state', 'registry-mcp'), { recursive: true, mode: 0o700 });
  return state.createStatePort({
    home,
    pluginId: 'registry-mcp',
    files: [McpRegistrySwitch, McpRegistryCacheHeadFile, McpRegistryCachePartFile],
    fs: state.createNodeHostFs(),
  });
}

const storeOf = (count: number): RowStore => {
  const store = new RowStore();
  for (let at = 0; at < count; at += 1) {
    const row: McpRegistryCachedRow = [
      `io.example/server-${String(at)}`,
      `A server that does thing number ${String(at)} for people who need it, in one line.`,
      '1.2.3',
    ];
    store.upsert(row, 1_000_000);
  }
  return store;
};
const live = (): void => undefined;
const yielded = async (): Promise<void> => await new Promise(resolve => setImmediate(resolve));
const meta = { since: '2026-12-20T09:55:00.000Z', fullAt: 1, checkedAt: 2 };

test('a hundred thousand kept rows are written and read without holding the thread over 10 ms', async () => {
  const port = await statePort();
  const store = storeOf(ROWS);

  const wrote = await gapsOf(async () => await cacheStore(port, yielded).save(store, meta, live));
  let size = 0;
  const read = await gapsOf(async () => {
    size = (await cacheStore(port, yielded).load())?.store.size ?? 0;
  });

  const parts = Math.ceil(ROWS / MCP_REGISTRY_PART_ROWS);
  console.log(
    `registry-mcp ${String(ROWS)} rows in ${String(parts)} parts, writing: ${describeGaps(wrote.gaps, BUDGET_MS)}`,
  );
  console.log(
    `registry-mcp ${String(ROWS)} rows in ${String(parts)} parts, reading: ${describeGaps(read.gaps, BUDGET_MS)}`,
  );
  expect(size).toBe(ROWS);
  expect(holdProblems(wrote.gaps, BUDGET_MS)).toEqual([]);
  expect(holdProblems(read.gaps, BUDGET_MS)).toEqual([]);
}, 120_000);
