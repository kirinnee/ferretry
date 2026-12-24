import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadavg, tmpdir } from 'node:os';
import { state as kernelState } from '@ferretry/kernel/host';
import { AttemptsFile } from '../../../../../core/mailbox/contract/attempts.state.ts';
import { SENDS_STATE } from '../../../contract/index.ts';
import { tailDeliveryWorld } from '../../support/tail-delivery-world.ts';

const percentile = (values: readonly number[], fraction: number): number => {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * fraction))] ?? 0;
};

async function profile(home: string, throughTail: boolean) {
  const fs = kernelState.createNodeHostFs();
  const mainState = kernelState.createStatePort({ home, pluginId: 'conversation', files: [SENDS_STATE], fs });
  const attemptState = kernelState.createStatePort({ home, pluginId: 'mailbox', files: [AttemptsFile], fs });
  const w = tailDeliveryWorld({ throughTail, remote: false, mainState, attemptState });
  try {
    for (let index = 0; index < 120; index += 1) {
      const sendId = `invented-latency-${index}`;
      await w.submit(sendId, `Invented idle words ${index}.`, { typed: true });
      await w.drain();
      if (throughTail) await w.show(sendId);
    }
    const timings = [...w.latencies.values()].slice(20);
    expect(timings).toHaveLength(100);
    expect(timings.every(timing => timing.typed !== undefined)).toBe(true);
    const handed = timings.map(timing => (timing.handed ?? timing.typed ?? timing.accepted) - timing.accepted);
    const typed = timings.map(timing => (timing.typed ?? timing.accepted) - timing.accepted);
    if (throughTail) expect(w.requests).toHaveLength(120);
    return {
      tail: throughTail,
      p50Hand: percentile(handed, 0.5),
      p95Hand: percentile(handed, 0.95),
      p50Typed: percentile(typed, 0.5),
      p95Typed: percentile(typed, 0.95),
    };
  } finally {
    await w.stop();
  }
}

async function control(home: string) {
  const folder = join(home, 'state/mailbox/invented-recipient');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = join(folder, 'latency-control.jsonl');
  const line = Buffer.from('x'.repeat(499) + '\n');
  const samples: number[] = [];
  let barriers = 0;
  for (let index = 0; index < 120; index += 1) {
    const started = performance.now();
    for (let barrier = 0; barrier < 4; barrier += 1) {
      // HostFs.appendLine opens and closes each append; the control pays the same lifecycle for each barrier.
      const handle = await open(file, 'a', 0o600);
      try {
        await handle.writeFile(line);
        await handle.sync();
        barriers += 1;
      } finally {
        await handle.close();
      }
    }
    if (index >= 20) samples.push(performance.now() - started);
  }
  expect(barriers).toBe(480);
  expect(samples).toHaveLength(100);
  return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95) };
}

/**
 * What delivery through the Tail (saved attempt, hand-over, claim, typing) adds to a message for an idle ferret, beside the same send
 * without it: at the 95th percentile at most 20 ms. The target is 50 ms; 20 is the alarm, set 2026-12-24 when single measurements on
 * GitHub's runners were about 7 to 12 ms, once 14.3.
 * The four disk barriers are printed for the reader and judge nothing: the limit used to be 2.5 times their time, so a FASTER disk was red.
 */
const ADDED_P95_MS = 20;

test('delivery through the Tail adds at most 20 ms to an idle send at the p95', async () => {
  const triples = [];
  for (let triple = 1; triple <= 3; triple += 1) {
    const home = await mkdtemp(join(tmpdir(), 'fy-tail-latency-'));
    try {
      console.log(JSON.stringify({ kind: 'idle-delivery-phase', triple, profile: 'A', load: loadavg() }));
      const before = await profile(join(home, 'base'), false);
      const tailHome = join(home, 'tail');
      console.log(JSON.stringify({ kind: 'idle-delivery-phase', triple, profile: 'C', load: loadavg() }));
      const barriers = await control(tailHome);
      console.log(JSON.stringify({ kind: 'idle-delivery-phase', triple, profile: 'B', load: loadavg() }));
      const after = await profile(tailHome, true);
      expect(barriers.p95).toBeGreaterThan(0);
      const addedP95Ms = after.p95Typed - before.p95Typed;
      expect(addedP95Ms).toBeGreaterThan(0);
      triples.push({ triple, before, control: barriers, after, addedP95Ms, ratio: addedP95Ms / barriers.p95 });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
  const medianRatio = percentile(
    triples.map(triple => triple.ratio),
    0.5,
  );
  const medianAddedP95Ms = percentile(
    triples.map(triple => triple.addedP95Ms),
    0.5,
  );
  console.log(
    JSON.stringify({
      kind: 'idle-delivery-latency',
      samples: 100,
      warmup: 20,
      physical: 'controlled harness; real Main and attempts filesystem writers',
      control: 'four 500-byte append/fsync barriers in the same folder, open/close for each append',
      triples,
      medianRatio,
      medianAddedP95Ms,
      limitAddedP95Ms: ADDED_P95_MS,
      tailStartedWrites: 360,
      targetMs: 50,
    }),
  );
  expect(medianAddedP95Ms).toBeLessThanOrEqual(ADDED_P95_MS);
}, 120000);
