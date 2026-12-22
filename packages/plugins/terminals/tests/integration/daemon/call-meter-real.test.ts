/** The meter against the real kernel's /proc (Linux): a child that burns CPU, and one that holds memory. */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { procReads } from '../../../daemon/adapters/call-meter/proc-reads.ts';
import { Meter } from '../../../daemon/lib/call-meter/meter.ts';

const linux = process.platform === 'linux';
const root = {
  pid: process.pid,
  start: Number(readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1)?.split(' ')[19]),
};
const FILE = 'd'.repeat(16);

/** `ready`: the child prints its own resident size once it holds what it will hold; that line comes back with the row. */
async function call(script: string, ready = false) {
  const meter = new Meter({ look: procReads(), cost: () => performance.now() });
  meter.setRoot('f', root);
  const at = Date.now();
  await meter.start('f', 'c', FILE, 1, at, at);
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: ready ? 'pipe' : 'ignore', stderr: 'ignore' });
  const first = ready ? await child.stdout?.getReader().read() : undefined;
  const said = first?.value === undefined ? '' : new TextDecoder().decode(first.value);
  await Bun.sleep(2100); // the meter looks every 2 s
  await meter.tick(Date.now(), false);
  await child.exited;
  await meter.end('f', 'c', Date.now(), Date.now());
  const [row] = meter.drain();
  if (row === undefined) throw new Error('the meter wrote no row');
  return { ...row, said: Number(said) };
}

describe.skipIf(!linux)('the call meter on a real machine', () => {
  it('measures a child that burns about one second of CPU', async () => {
    const row = await call('const t=Date.now();while(Date.now()-t<1000);');
    expect(row.how).toBe('own');
    expect(row.cpuMs).toBeGreaterThan(800);
    expect(row.cpuMs).toBeLessThan(1500);
  });

  it('shows a child that holds 200 MB', async () => {
    // The child keeps touching its pages (a busy host reclaims idle ones) and the proof is against what it says it holds.
    const script =
      'const a=new Uint8Array(200e6).fill(1);console.log(Number(require("fs").readFileSync("/proc/self/statm","utf8").split(" ")[1])*4096);const t=setInterval(()=>{for(let i=0;i<a.length;i+=4096)a[i]++},100);await Bun.sleep(3000);clearInterval(t);';
    const row = await call(script, true);
    expect(row.how).toBe('own');
    expect(row.said).toBeGreaterThan(50e6);
    expect(row.peakBytes).toBeGreaterThan(row.said * 0.7);
  });
});
