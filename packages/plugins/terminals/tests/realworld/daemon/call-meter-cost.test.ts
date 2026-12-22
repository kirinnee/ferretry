/**
 * What the call meter costs at about 62 ferrets (docs/call-meter.md): CPU of the meter's own looks, as a share of ONE core, when
 * every ferret has a command open and is looked at every 2 s (the steady rate). Real processes, so it runs in the realworld tier only;
 * it prints its numbers and holds the budget the owner set (0.7% of one core; 0.5% was the cost before the command tree).
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { procReads } from '../../../daemon/adapters/call-meter/proc-reads.ts';
import { Meter } from '../../../daemon/lib/call-meter/meter.ts';

const FERRETS = Number(process.env.METER_FERRETS ?? 62);
/** A pane: a shell with 14 idle helpers (an agent and its servers), and one command below it that leads its own session and has 4 processes. */
const PANE =
  'for i in $(seq 14); do sleep 300 & done; setsid bash -c "sleep 300 & sleep 300 & sleep 300 & wait" & wait';
const startOf = (pid: number): number =>
  Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)?.split(' ')[19]);

describe.skipIf(process.platform !== 'linux')('the call meter at about 62 ferrets', () => {
  it('costs less than 0.7% of one core with a command open in every ferret', async () => {
    const panes = Array.from({ length: FERRETS }, () =>
      Bun.spawn(['bash', '-c', PANE], { stdout: 'ignore', stderr: 'ignore' }),
    );
    try {
      await Bun.sleep(3_000);
      const reads = procReads();
      const meter = new Meter(reads);
      for (const [i, p] of panes.entries()) meter.setRoot(`f${i}`, { pid: p.pid, start: startOf(p.pid) });
      for (let i = 0; i < panes.length; i++)
        await meter.start(`f${i}`, 'c', 'd'.repeat(16), 1, reads.clock(), 'stamped');
      const turn = async (): Promise<void> => {
        await Bun.sleep(1_000);
        await meter.tick(false);
      };
      for (let s = 0; s < 12; s++) await turn(); // past the first 10 s of looks every second
      const from = process.cpuUsage();
      const began = Bun.nanoseconds();
      for (let s = 0; s < 40; s++) await turn();
      const used = process.cpuUsage(from);
      const wall = (Bun.nanoseconds() - began) / 1e9;
      const share = ((used.user + used.system) / 1e6 / wall) * 100;
      console.log(
        JSON.stringify({
          ferrets: FERRETS,
          processesPerFerret: 20,
          wallS: Math.round(wall),
          cpuShareOfOneCorePct: Number(share.toFixed(3)),
        }),
      );
      expect(share).toBeLessThan(0.7);
    } finally {
      for (const p of panes) p.kill();
    }
  }, 120_000);
});
