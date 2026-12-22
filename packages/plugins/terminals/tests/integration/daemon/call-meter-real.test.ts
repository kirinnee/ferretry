/** The meter against the real kernel's /proc (Linux): a command that burns CPU, and one that holds memory. */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { procReads } from '../../../daemon/adapters/call-meter/proc-reads.ts';
import { Meter } from '../../../daemon/lib/call-meter/meter.ts';

const linux = process.platform === 'linux';
const root = {
  pid: process.pid,
  start: Number(readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1)?.split(' ')[19]),
};

/** The child is a session leader like a shell tool's command; it prints what it really used when it is done, so a starved host cannot break the comparison. */
async function call(script: string) {
  const reads = procReads();
  const meter = new Meter(reads);
  meter.setRoot('f', root);
  const at = reads.clock();
  await meter.start('f', 'c', 'd'.repeat(16), 1, at, 'stamped');
  const child = Bun.spawn([process.execPath, '-e', script], { detached: true, stdout: 'pipe', stderr: 'ignore' });
  const startedAt = reads.clock(); // what Claude's call-started would say: the moment the command began
  const out = new Response(child.stdout).text();
  while (child.exitCode === null) {
    await Bun.sleep(250);
    await meter.tick(false);
  }
  await meter.end('f', 'c', reads.clock(), startedAt);
  await Bun.sleep(1200);
  await meter.tick(false);
  const [row] = meter.drain();
  if (row === undefined) throw new Error('the meter wrote no row');
  return { row, said: Number((await out).trim()) };
}

describe.skipIf(!linux)('the call meter on a real machine', () => {
  it('says at least what a command that burns CPU for its own 8 s used, and never more', async () => {
    const { row, said } = await call(
      'const u=()=>{const c=process.cpuUsage();return(c.user+c.system)/1000};while(u()<8000);console.log(u())',
    );
    expect(row).toMatchObject({ how: 'seen', why: null });
    expect(row.cpuMs).toBeLessThanOrEqual(said + 50);
    expect(row.cpuMs).toBeGreaterThan(said * 0.6);
  });

  it('shows at least most of what the largest process of a command that holds 200 MB held', async () => {
    // The child keeps touching its pages (a busy host reclaims idle ones) and the proof is against what it says it holds.
    const script =
      'const a=new Uint8Array(200e6).fill(1);const t=setInterval(()=>{for(let i=0;i<a.length;i+=4096)a[i]++},100);await Bun.sleep(6000);console.log(Number(require("fs").readFileSync("/proc/self/statm","utf8").split(" ").slice(1,2))*4096);clearInterval(t);';
    const { row, said } = await call(script);
    expect(row.how).toBe('seen');
    expect(said).toBeGreaterThan(50e6);
    expect(row.peakBytes).toBeGreaterThan(said * 0.7);
    expect(row.peakBytes).toBeLessThan(said * 1.3);
  });
});
