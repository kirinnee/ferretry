/** The meter against the real kernel's /proc (Linux): a command that burns CPU, and one that holds memory. */
import { describe, expect, it } from 'bun:test';
import { BURN, bunArgv, callArgv, linux } from './support/real-call.ts';

describe.skipIf(!linux)('the call meter on a real machine', () => {
  it('says at least what a command that burns CPU for its own 8 s used, and never more', async () => {
    const { row, said } = await callArgv(bunArgv(BURN));
    expect(row).toMatchObject({ how: 'seen', why: null });
    expect(row.cpuMs).toBeLessThanOrEqual(said + 50);
    expect(row.cpuMs).toBeGreaterThan(said * 0.6);
  });

  it('shows at least most of what the largest process of a command that holds 200 MB held', async () => {
    // The child keeps touching its pages (a busy host reclaims idle ones) and the proof is against what it says it holds.
    const script =
      'const a=new Uint8Array(200e6).fill(1);const t=setInterval(()=>{for(let i=0;i<a.length;i+=4096)a[i]++},100);await Bun.sleep(6000);console.log(Number(require("fs").readFileSync("/proc/self/statm","utf8").split(" ").slice(1,2))*4096);clearInterval(t);';
    const { row, said } = await callArgv(bunArgv(script));
    expect(row.how).toBe('seen');
    expect(said).toBeGreaterThan(50e6);
    expect(row.peakBytes).toBeGreaterThan(said * 0.7);
    expect(row.peakBytes).toBeLessThan(said * 1.3);
  });
});
