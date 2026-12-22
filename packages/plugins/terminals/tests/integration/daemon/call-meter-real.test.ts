/** The meter against the real kernel's /proc (Linux): a command that burns CPU, and one that holds memory. */
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { procReads } from '../../../daemon/adapters/call-meter/proc-reads.ts';
import { Meter } from '../../../daemon/lib/call-meter/meter.ts';

const linux = process.platform === 'linux';
const root = {
  pid: process.pid,
  start: Number(readFileSync('/proc/self/stat', 'utf8').split(') ').at(-1)?.split(' ')[19]),
};

/** The child is a session leader like a shell tool's command; it prints what it really used when it is done, so a starved host cannot break the comparison. */
const bunArgv = (script: string): string[] => [process.execPath, '-e', script];
async function call(script: string) {
  return await callArgv(bunArgv(script));
}
async function callArgv(argv: string[]) {
  const reads = procReads();
  const meter = new Meter(reads);
  meter.setRoot('f', root);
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

/** A program that calls itself `name`: a link to bash (comm is the link's name). Its words are what the meter reads; nothing here is a real nix or direnv. */
const bash = Bun.which('bash');
const BURN = 'const u=()=>{const c=process.cpuUsage();return(c.user+c.system)/1000};while(u()<8000);console.log(u())';

describe.skipIf(!linux || bash === null)('the command tree on a real machine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-tree-'));
  for (const name of ['direnv', 'nix']) symlinkSync(bash as string, join(dir, name));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const words = (r: { tree: readonly { words: readonly string[] }[] | null }): string[] =>
    (r.tree ?? []).map(t => t.words.join('>'));
  const isBun = (w: string): boolean => w.endsWith('>bun') || w.endsWith('>node'); // bun may name its main thread MainThread

  it('puts the CPU of a shell that starts direnv > bash > bun on the stack of the program that used it, at least and never above the truth', async () => {
    const inner = `${bash} -c '"$0" -e "$1"; true' ${process.execPath} '${BURN}'; true`;
    const { row, said } = await callArgv([join(dir, 'direnv'), '-c', inner]);
    expect(row).toMatchObject({ how: 'seen', away: false });
    const tree = row.tree ?? [];
    const sum = tree.reduce((n, t) => n + t.cpuMs, 0);
    expect(sum).toBeLessThanOrEqual(row.cpuMs as number);
    expect(sum).toBeLessThanOrEqual(said + 50);
    const burner = tree.find(t => isBun(t.words.join('>')));
    expect(words(row)).toContain('direnv');
    expect(burner?.words.slice(0, 2)).toEqual(['direnv', 'bash']);
    expect(burner?.cpuMs).toBeGreaterThan(said * 0.6);
    expect(burner?.cpuMs).toBeLessThanOrEqual(said + 50);
    expect(tree[0]).toBe(burner); // the largest stack is the burner: that is what cost the time
    expect(burner?.peakBytes).toBeGreaterThan(0);
    expect(burner?.selfMs).toBeGreaterThan(0); // nothing runs under the burner
    console.log(JSON.stringify({ said, tree }));
  });

  it('moves the CPU of a process that runs another program to the word it has now', async () => {
    // `nix` (a link to bash) does a little, then becomes bun (exec): one process, two words
    const inner = `sleep 1.5; exec ${process.execPath} -e '${BURN}'`;
    const { row, said } = await callArgv([join(dir, 'nix'), '-c', inner]);
    expect(row).toMatchObject({ how: 'seen', away: true });
    const tree = row.tree ?? [];
    expect(tree.reduce((n, t) => n + t.cpuMs, 0)).toBeLessThanOrEqual(said + 50);
    console.log(JSON.stringify({ said, tree }));
    expect(tree.some(t => ['bun', 'node'].includes(t.words.join('>')) && t.cpuMs > said * 0.6)).toBe(true); // a one-word stack: the program itself, below nothing
  });
});
