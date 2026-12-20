import { afterAll, beforeAll, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCalls } from '@ferretry/std/testing/gaps';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../host/roots.ts';
import type { FencedPath } from '../../../contract/bound.ts';
import type { RootHandle } from '../../../contract/ports.ts';

let box: string, root: RootHandle, file: FencedPath, folder: FencedPath;
beforeAll(async () => {
  box = await mkdtemp(`${tmpdir()}/pf2-perf-box-`);
  const home = `${box}/home`,
    base = `${home}/state/codex/agent-homes/f1/proj/sub/deep`;
  await mkdir(base, { recursive: true, mode: 0o700 });
  // 4,000 folders plus their private leaves: the 8,000-key shape from the PF2 plan.
  for (let batch = 0; batch < 4000; batch += 64)
    await Promise.all(
      Array.from({ length: Math.min(64, 4000 - batch) }, async (_, offset) => {
        const session = `${home}/state/ferrets/sessions/s${batch + offset}`;
        await mkdir(session, { recursive: true, mode: 0o700 });
        await writeFile(`${session}/environment.json`, 'FAKE-private');
      }),
    );
  for (let batch = 0; batch < 1000; batch += 64)
    await Promise.all(
      Array.from({ length: Math.min(64, 1000 - batch) }, (_, offset) =>
        writeFile(`${base}/file-${batch + offset}.txt`, 'public control'),
      ),
    );
  root = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'codex', worktrees: `${home}-worktrees` },
    ['agent-homes'],
    () => undefined,
    { privateFiles: ['state/ferrets/sessions/*/environment.json'], privateRecheckMs: 5000 },
  ).root('agent-homes', { subfolder: 'f1' });
  const at = root.resolve('proj/sub/deep/file-0.txt'),
    directory = root.resolve('proj/sub/deep');
  if (!at.ok || !directory.ok) throw new Error('fixture path');
  file = at.value;
  folder = directory.value;
  for (let warm = 0; warm < 100; warm++) await root.readText(file);
}, 60_000);
afterAll(async () => {
  if (box !== undefined) await rm(box, { recursive: true, force: true });
}, 30_000);

test('SEC-PF2 warm reads with 8,000 private keys stay bounded', async () => {
  const samples: number[] = [];
  for (let batch = 0; batch < 3; batch++) {
    const start = performance.now();
    for (let read = 0; read < 100; read++) expect(await root.readText(file)).toBe('public control');
    samples.push((performance.now() - start) * 10);
  }
  const us = samples.sort((a, b) => a - b)[1] as number;
  console.info(`PF2 warm read: ${us.toFixed(1)} us`);
  // A supplied same-machine PF1 measurement checks the plan's 1.6x relative gate; CI also has an absolute ceiling.
  const baseline = Number(process.env.PF2_PF1_BASELINE_US);
  expect(us).toBeLessThan(Number.isFinite(baseline) && baseline > 0 ? baseline * 1.6 : 2500);
}, 15_000);

test('SEC-PF2 a 1,000-entry listing stays below 250 ms without sharing walks across calls', async () => {
  // Every call is a whole listing of its own (no walk is shared across calls): a listing is over 30 ms, so 11 of them, judged by the p90.
  const { durations, last: names } = await timeCalls(async () => await root.entries(folder), P90_CALLS);
  console.info(`PF2 1,000-entry listing: ${describeCalls(durations, 250)}`);
  expect(names.length).toBe(1000);
  expect(callProblems(durations, 250)).toEqual([]);
}, 15_000);
