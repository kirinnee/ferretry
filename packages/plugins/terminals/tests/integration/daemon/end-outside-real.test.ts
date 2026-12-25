/**
 * The end on REAL processes, and only ones THIS TEST started as its own children: a `sleep` it spawns and signals through the
 * real path. No process of the machine is ever listed, so none is ever signalled. Run on a test server (a shared computer's
 * tests use stand-ins).
 *
 * Whether the group this runs in lets a child be ended at all (a person's tmux or login group refuses it, rightly) is decided
 * BEFORE the tests, so a refused group shows as a SKIP in the report, never as a pass that proved nothing. On a test server
 * these run: the gate counts 0 skips of this file there.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { fsProcSource } from '../../../daemon/adapters/proc/fs-proc-source.ts';
import { endListed, type ListedProcess } from '../../../daemon/lib/end-outside/ender.ts';
import { type NeverContext, neverSet, neverVerdictOf } from '../../../daemon/lib/end-outside/never.ts';
import { programOf, readProcFacts, readProcTable } from '../../../daemon/lib/end-outside/proc-facts.ts';

const linux = process.platform === 'linux';
const children: ReturnType<typeof Bun.spawn>[] = [];
afterAll(() => {
  for (const child of children.splice(0)) child.kill();
});

const context = (): NeverContext => ({ selfUid: process.getuid?.(), self: [{ pid: process.pid, start: '' }] });

/** The verdict for one fresh child of this test: 'free' when no rule protects it in this group. */
async function verdictForChild(): Promise<string> {
  if (!linux) return 'not-linux';
  const child = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
  try {
    const source = fsProcSource();
    const facts = await readProcFacts(source, child.pid);
    const table = await readProcTable(source);
    const verdict = neverVerdictOf(
      { pid: child.pid, start: facts?.start ?? '' },
      table,
      neverSet(table, context()),
      context(),
    );
    return verdict.kind === 'never' ? `never:${verdict.reason}` : verdict.kind;
  } finally {
    child.kill();
  }
}

const group = await verdictForChild();
const runnable = group === 'free';
if (!runnable) console.warn(`end-outside-real: skipped, the group of this run gives a child the verdict "${group}"`);

describe.skipIf(!runnable)('end-outside on real children of this test', () => {
  it('reads a child by number and start, with no command line, and the never-list finds it free', async () => {
    const child = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
    children.push(child);
    const source = fsProcSource();
    const facts = await readProcFacts(source, child.pid);
    expect(facts?.pid).toBe(child.pid);
    expect(programOf(facts?.exe)).toBe('sleep');
    expect(facts?.uid).toBe(process.getuid?.());
    expect(Object.keys(facts ?? {}).sort()).toEqual(['cgroup', 'comm', 'exe', 'pid', 'ppid', 'start', 'state', 'uid']);
    const table = await readProcTable(source);
    const verdict = neverVerdictOf(
      { pid: child.pid, start: facts?.start ?? '' },
      table,
      neverSet(table, context()),
      context(),
    );
    expect(verdict).toEqual({ kind: 'free' });
  });

  it('sends one TERM to its own child and sees it gone; a second row with another start is changed and untouched', async () => {
    const child = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
    const bystander = Bun.spawn(['sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
    children.push(child, bystander);
    const source = fsProcSource();
    const facts = await readProcFacts(source, child.pid);
    const row = (pid: number, start: string): ListedProcess => ({
      id: `p${pid}`,
      pid,
      start,
      program: 'sleep',
      cgroup: facts?.cgroup,
      whose: 'person',
      means: 'own',
    });
    const signalled: number[] = [];
    const outcomes = await endListed([row(child.pid, facts?.start ?? ''), row(bystander.pid, '1')], {
      source,
      neverContext: context,
      whoseContext: () => ({ stateOf: async () => undefined }),
      caller: 'a1',
      terminate: pid => {
        signalled.push(pid);
        process.kill(pid, 'SIGTERM');
      },
      stopFerret: async () => false,
      sleep: async ms => void (await Bun.sleep(ms)),
    });
    expect(outcomes).toEqual([
      { id: `p${child.pid}`, result: 'ended' },
      { id: `p${bystander.pid}`, result: 'changed' },
    ]);
    expect(signalled).toEqual([child.pid]);
    expect(await readProcFacts(source, bystander.pid)).toBeDefined();
  });
});
