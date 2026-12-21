import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { state as kernelState } from '@ferretry/kernel/host';
import mailboxManifest from '@ferretry/core-mailbox/manifest';
import { SENDS_STATE } from '../../../contract/index.ts';
import { tailDeliveryWorld } from '../../support/tail-delivery-world.ts';

const percentile = (values: readonly number[], fraction: number): number => {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * fraction))] ?? 0;
};

test('idle accept-to-hand and physical-start latency includes the Tail started write, with at most fifty milliseconds regression', async () => {
  const profiles: { tail: boolean; p50Hand: number; p95Hand: number; p50Typed: number; p95Typed: number }[] = [];
  for (const throughTail of [false, true]) {
    const home = await mkdtemp(join(tmpdir(), 'fy-tail-latency-'));
    const fs = kernelState.createNodeHostFs();
    const mainState = kernelState.createStatePort({ home, pluginId: 'conversation', files: [SENDS_STATE], fs });
    const attemptState = kernelState.createStatePort({ home, pluginId: 'mailbox', files: mailboxManifest.state, fs });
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
      profiles.push({
        tail: throughTail,
        p50Hand: percentile(handed, 0.5),
        p95Hand: percentile(handed, 0.95),
        p50Typed: percentile(typed, 0.5),
        p95Typed: percentile(typed, 0.95),
      });
      if (throughTail) expect(w.requests).toHaveLength(120);
    } finally {
      await w.stop();
      await rm(home, { recursive: true, force: true });
    }
  }
  const before = profiles[0],
    after = profiles[1];
  if (before === undefined || after === undefined) throw new Error('the latency profiles are missing');
  console.log(
    JSON.stringify({
      kind: 'idle-delivery-latency',
      samples: 100,
      warmup: 20,
      physical: 'controlled harness; real Main and attempts filesystem writers',
      profiles,
      p50RegressionMs: after.p50Typed - before.p50Typed,
      p95RegressionMs: after.p95Typed - before.p95Typed,
      tailStartedWrites: 120,
    }),
  );
  expect(after.p50Typed - before.p50Typed).toBeLessThanOrEqual(50);
  expect(after.p95Typed - before.p95Typed).toBeLessThanOrEqual(50);
}, 120000);
