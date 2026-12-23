/**
 * START-LINE test, the load side: a CPU burner made of this script's OWN processes (nice 19, each under `timeout 1000`, PIDs written down,
 * ended one by one), plus /proc/pressure/cpu + loadavg + free memory every 15 s into one file. Run on the server beside two walks
 * (`machine.ts --only S30 --role a|b`); the three meet in /tmp/mw-startline by files.
 *   bun startline-burner.ts [--procs 96]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = '/tmp/mw-startline';
mkdirSync(dir, { recursive: true });
const logFile = join(dir, 'pressure.log');
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const now = (): string => new Date().toISOString().slice(11, 19);
const procs = Number(process.argv.includes('--procs') ? process.argv[process.argv.indexOf('--procs') + 1] : 96) || 96;

const sample = (): string => {
  const psi = readFileSync('/proc/pressure/cpu', 'utf8').split('\n')[0] ?? '';
  const some10 = /avg10=([0-9.]+)/u.exec(psi)?.[1] ?? '?';
  const load = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
  const mem = /MemAvailable:\s+(\d+)/u.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? '?';
  return `${now()} cpu-stall-avg10=${some10}% load=${load} (32 cpus) mem-available=${Math.round(Number(mem) / 1048576)} GiB`;
};
const note = (line: string): void => {
  console.log(line);
  appendFileSync(logFile, `${line}\n`);
};
for (const f of ['go', 'burner-stopped', 'done-a', 'done-b', 'ready-a', 'ready-b', 'burner.pids']) {
  try {
    writeFileSync(join(dir, f), '');
    // a stale marker from an earlier run must not count: emptied files are removed again below
  } catch {
    /* ok */
  }
}
const { rmSync } = await import('node:fs');
for (const f of ['go', 'burner-stopped', 'done-a', 'done-b', 'ready-a', 'ready-b', 'burner.pids'])
  rmSync(join(dir, f), { force: true });
writeFileSync(logFile, '');
note(`${now()} burner: waiting for both walks (ready-a, ready-b)`);
const until = Date.now() + 25 * 60_000;
while (Date.now() < until && !(existsSync(join(dir, 'ready-a')) && existsSync(join(dir, 'ready-b')))) {
  await sleep(3000);
  if (Date.now() % 30_000 < 3000) note(`${sample()} (waiting)`);
}
note(`${sample()} (before the burner)`);
const pids: number[] = [];
for (let i = 0; i < procs; i++) {
  const child = Bun.spawn(['nice', '-n', '19', 'timeout', '1000', 'sh', '-c', 'while :; do :; done'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  pids.push(child.pid);
}
writeFileSync(join(dir, 'burner.pids'), pids.join('\n'));
note(`${now()} burner: ${pids.length} processes started (nice 19, timeout 1000), PIDs in ${join(dir, 'burner.pids')}`);
// the walks go when the stall is over 50% (or after 90 s at the latest)
const t0 = Date.now();
let over = 0;
while (Date.now() - t0 < 90_000 && over < 2) {
  await sleep(15_000);
  const line = sample();
  note(line);
  if (Number(/stall-avg10=([0-9.]+)/u.exec(line)?.[1] ?? 0) > 50) over++;
}
writeFileSync(join(dir, 'go'), now());
note(`${now()} GO: the leads start their 3 helpers now`);
const stop = Date.now() + 17 * 60_000;
while (Date.now() < stop && !(existsSync(join(dir, 'done-a')) && existsSync(join(dir, 'done-b')))) {
  await sleep(15_000);
  note(sample());
}
// end the burner, one process at a time
let ended = 0;
for (const pid of pids) {
  try {
    process.kill(pid, 'SIGTERM');
    ended++;
  } catch {
    /* already gone */
  }
  await sleep(200);
}
writeFileSync(join(dir, 'burner-stopped'), now());
note(`${sample()} burner ended: ${ended} of ${pids.length} processes stopped one by one`);
const tail = Date.now() + 7 * 60_000;
while (Date.now() < tail) {
  await sleep(15_000);
  note(`${sample()} (after the burner)`);
}
console.log(`PRESSURE LOG ${logFile}`);
console.log(
  readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(l => l.includes('stall'))
    .filter((_, i) => i % 3 === 0)
    .join('\n'),
);
