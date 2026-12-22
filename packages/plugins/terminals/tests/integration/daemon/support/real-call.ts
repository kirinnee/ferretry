/** One real command, measured by the real meter against the kernel's /proc (Linux): shared by the two call meter files on a real machine. */
import { readFileSync } from 'node:fs';
import { procReads } from '../../../../daemon/adapters/call-meter/proc-reads.ts';
import { Meter } from '../../../../daemon/lib/call-meter/meter.ts';

export const linux = process.platform === 'linux';
/** This process, as the meter knows a ferret: read when a test asks, since only Linux has the file. */
const self = () => ({
  pid: process.pid,
  start: Number(readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1)?.split(' ')[19]),
});

/** A script that uses its own 8 s of CPU (long enough for the 80% rule) and says what it used. */
export const BURN =
  'const u=()=>{const c=process.cpuUsage();return(c.user+c.system)/1000};while(u()<8000);console.log(u())';

/** The child is a session leader like a shell tool's command; it prints what it really used when it is done, so a starved host cannot break the comparison. */
export const bunArgv = (script: string): string[] => [process.execPath, '-e', script];
export async function callArgv(argv: string[]) {
  const reads = procReads();
  const meter = new Meter(reads);
  meter.setRoot('f', self());
  const at = reads.clock();
  await meter.start('f', 'c', 'd'.repeat(16), 1, at, 'stamped');
  const child = Bun.spawn(argv, { detached: true, stdout: 'pipe', stderr: 'ignore' });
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
