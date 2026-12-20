/**
 * What one `fy` call costs, on the binary a release ships (FY-STARTUP, docs/performance.md § Every fy call is small).
 * Agents run `fy` thousands of times; when every call evaluated the whole CLI, `fy --version` took 0.74 CPU-s and 207 MB.
 *
 * The binary is compiled once by the one release compile (`scripts/release/compile-executable.ts`, so the split and the
 * bytecode it gives the CLI are what is measured) for this host. Each call is a fresh process, and what is counted is
 * THAT process's own CPU (user + system) and peak memory as the kernel reports them for the child: not the wall clock,
 * so a busy runner's queueing is not charged to the code. The shared helper judges the p90 of 11 calls (and fails any
 * one call over 10x the budget).
 *
 * The daemon-talking call is `fy ps` against a stand-in daemon that answers as a daemon of this very build does (its
 * health, every package's contract hash read from the generated registry, and an empty ferret list): the plugin's
 * manifest and half load, the guard runs and the route is called, as on a real machine.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import pkg from '../../package.json' with { type: 'json' };
import { registry } from '../../src/generated/commands.ts';
import { HEALTH, standInDaemon } from '../integration/support/stand-in-daemon.ts';

const REPO = resolve(import.meta.dir, '../../../..');
const ENTRY = join('packages/cli', Object.values(pkg.bin)[0] ?? 'bin/fy.ts');

/** The budgets (owner's goal for FY-STARTUP): CPU-seconds as milliseconds, memory in megabytes. */
const VERSION_CPU_MS = 50;
const CALL_CPU_MS = 150;
const CALL_RSS_MB = 80;

let scratch = '';
let binary = '';

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'fy-startup-'));
  binary = join(scratch, 'fy');
  const compile = Bun.spawnSync(
    [process.execPath, 'scripts/release/compile-executable.ts', '--entry', ENTRY, '--outfile', binary],
    { cwd: REPO, stdout: 'pipe', stderr: 'pipe' },
  );
  if (compile.exitCode !== 0) throw new Error(`the release compile failed: ${compile.stderr.toString()}`);
}, 300_000);

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** The inventory a daemon of this build answers: the Kernel and every package, each with the hash this `fy` holds. */
const INVENTORY = {
  protocol: 1,
  plugins: [
    { id: 'kernel', on: true, contract: registry.kernel.contract },
    ...registry.plugins.map(entry => ({ id: entry.id, on: true, contract: entry.contract })),
  ],
};

interface Cost {
  readonly cpuMs: number;
  readonly rssMb: number;
  readonly code: number | null;
  readonly err: string;
}

/** One `fy` process to its end: its own CPU and peak memory, as the kernel accounted them for the child. */
async function costOf(args: readonly string[], env: Record<string, string>): Promise<Cost> {
  const child = Bun.spawn([binary, ...args], {
    cwd: scratch,
    env: { HOME: scratch, FY_HOME: join(scratch, 'fy-home'), PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const err = await new Response(child.stderr).text();
  const code = await child.exited;
  const usage = child.resourceUsage();
  if (usage === undefined) throw new Error('the runtime reported no resource usage for the child');
  return {
    cpuMs: Number(usage.cpuTime.total) / 1000,
    rssMb: usage.maxRSS / (1024 * 1024),
    code,
    err,
  };
}

async function costsOf(args: readonly string[], env: Record<string, string> = {}): Promise<readonly Cost[]> {
  const costs: Cost[] = [];
  for (let call = 0; call < P90_CALLS; call += 1) costs.push(await costOf(args, env));
  return costs;
}

describe('the cost of one fy call (compiled)', () => {
  it('FY-STARTUP `fy --version` stays within 0.05 CPU-s', async () => {
    const costs = await costsOf(['--version']);
    for (const cost of costs) expect(cost.code, cost.err).toBe(0);
    const cpu = costs.map(cost => cost.cpuMs);
    console.info(`fy --version CPU: ${describeCalls(cpu, VERSION_CPU_MS)}`);
    expect(callProblems(cpu, VERSION_CPU_MS)).toEqual([]);
  });

  it('FY-STARTUP a daemon-talking call (`fy ps`) stays within 0.15 CPU-s and 80 MB', async () => {
    const { url, seen } = standInDaemon((_request, path) =>
      path === '/v1/health'
        ? Response.json(HEALTH)
        : path === '/v1/plugins'
          ? Response.json(INVENTORY)
          : path === '/v1/ferrets'
            ? Response.json([])
            : Response.json({ error: 'no' }, { status: 404 }),
    );
    const costs = await costsOf(['ps'], { FY_URL: url, FY_TOKEN: 'owner-token' });
    for (const cost of costs) expect(cost.code, cost.err).toBe(0);
    // It really reached the daemon: the call measured is the one an agent makes, not a refusal before it.
    expect(seen.filter(request => request.path === '/v1/ferrets').length).toBe(P90_CALLS);
    const cpu = costs.map(cost => cost.cpuMs);
    const rss = costs.map(cost => cost.rssMb);
    console.info(`fy ps CPU: ${describeCalls(cpu, CALL_CPU_MS)}`);
    // The helper speaks of milliseconds; these samples are megabytes.
    console.info(`fy ps peak memory: ${describeCalls(rss, CALL_RSS_MB).replaceAll(' ms', ' MB')}`);
    expect(callProblems(cpu, CALL_CPU_MS)).toEqual([]);
    expect(callProblems(rss, CALL_RSS_MB)).toEqual([]);
  });
});
