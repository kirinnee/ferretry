import { expect, test } from 'bun:test';
import { Follower } from '../../../daemon/adapters/held-pipes/follower.ts';
import { heldWorld, Lines, realClock } from '../../integration/daemon/support/held-fixture.ts';

test('bounds file lookups while an attached reader has no output', async () => {
  let elapsed = 0;
  let reads = 0;
  const follower = new Follower(
    {
      read: async () => {
        reads++;
        if (elapsed >= 1_000) follower.finish();
        return new Uint8Array();
      },
      close: async () => undefined,
    },
    {
      ...realClock,
      sleep: async delay => {
        elapsed += Number(delay);
      },
    },
    0,
    1024,
  );
  for await (const _record of follower.records()) {
    /* No output is produced. */
  }
  expect(reads).toBeLessThanOrEqual(12);
});

test('reports measured daemon CPU with and without one idle reader', async () => {
  const w = await heldWorld({ watchEveryMs: 250 });
  const result = await w.pipes.launch({ ferret: w.ferret, cwd: w.root, command: w.command() });
  if (!result.ok) throw new Error(result.error);
  try {
    const before = process.cpuUsage();
    await Bun.sleep(3_000);
    const base = process.cpuUsage(before);
    const lines = new Lines(result.value);
    const following = process.cpuUsage();
    await Bun.sleep(3_000);
    const reader = process.cpuUsage(following);
    const ms = (usage: NodeJS.CpuUsage) => ((usage.user + usage.system) / 3_000).toFixed(2);
    console.log(`held-pipes idle CPU ms/s: no-reader=${ms(base)} reader=${ms(reader)}`);
    expect(lines.lines).toEqual([]);
  } finally {
    await result.value.stop();
    await w.cleanup();
  }
}, 20_000);
