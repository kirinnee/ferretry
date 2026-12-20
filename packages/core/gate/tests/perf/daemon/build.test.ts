import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import { DEFAULT_GATE_CONFIG } from '../../../contract/index.ts';
import { aliasBomb, seeded, boot, CAP, origins, realConfig } from '../../support/build-world.ts';

/** G155, the SPEED and SIZE half: booting over the alias bomb takes under 1.5 s and under 1 GiB. The refusal is unit's. */
describe('grant provenance is read by the kernel, never by a parse of its own', () => {
  test('G155 the alias-bomb shape (one long string aliased to the cap): boot is quick and bounded', async () => {
    const bomb = aliasBomb();
    expect(bomb.length).toBeLessThanOrEqual(CAP);
    const durations: number[] = [];
    let grown = 0;
    for (let call = 0; call < P90_CALLS; call += 1) {
      // A fresh config file and a fresh boot for every call: the config is built outside the clock (~180 ms each, so 11 calls, a p90).
      const files = await realConfig(bomb);
      const rssBefore = process.memoryUsage().rss;
      const started = performance.now();
      const built = boot({ secrets: seeded, config: DEFAULT_GATE_CONFIG, writer: files.writer() });
      await built.jobs.get('gate.tokens')?.();
      await origins(built, map => map.get('fleet') === 'config file');
      durations.push(performance.now() - started);
      grown = Math.max(grown, process.memoryUsage().rss - rssBefore);
    }
    console.info(describeCalls(durations, 1_500));
    // `Bun.YAML.parse` of that text took 2.3 s and 5.4 GB; the kernel's read refuses it in one linear pass.
    expect(callProblems(durations, 1_500)).toEqual([]);
    expect(grown).toBeLessThan(1024 * 1024 * 1024);
  });
});
