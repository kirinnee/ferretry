/**
 * Merge consent's wiring (`mergeWiring`): lineage from Ferrets, the agenda joined when it arrives, the owner's question with
 * the kernel's clock behind its wait and deadline, and the topic grant's facts from Board, Asks and Loops.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MergeClaimsState, MergeGrantsState, MergeRequestsState, START_RULES } from '../../contract/index.ts';
import { AskPasses } from '../../daemon/features/gh-ask/passes.ts';
import { MERGE_WAIT_MS, mergeWiring, type MergeWiringPorts } from '../../daemon/features/merge-consent/wiring.ts';
import type { MergeTarget } from '../../daemon/features/merge-consent/resolver.ts';

const HEAD = 'a'.repeat(40);
const TARGET: MergeTarget = {
  project: '00000000-0000-4000-8000-000000000001',
  account: 'github-1' as never,
  repo: 'acme/app',
  number: 12,
  title: 'Fix',
  headSha: HEAD,
  ferret: 'lead-1',
};
const ROSTER: Record<string, { name?: string; parent?: string }> = {
  'lead-1': { name: 'jonas' },
  'helper-1': { parent: 'lead-1' },
  'helper-2': { parent: 'gone' },
};

function boot(extra: Partial<MergeWiringPorts> = {}) {
  const store = new StubAsksV2Store();
  const timers: { ms: number; fn: () => void }[] = [];
  const flags = { agenda: true, stopping: false };
  const ports: MergeWiringPorts = {
    state: new MemoryStateFolder().port([MergeClaimsState, MergeGrantsState, MergeRequestsState]),
    clock: {
      now: (() => new Date(0).toISOString()) as never,
      nowMs: () => 0,
      // The short waits are run at once; the long deadline timers are only recorded.
      after: ((ms: number, fn: () => void) => {
        timers.push({ ms, fn });
        if (ms <= 2_000) queueMicrotask(fn);
        return () => {};
      }) as never,
    },
    stopping: () => flags.stopping,
    ferrets: () => ({ get: async (id: string) => ROSTER[id], resolve: async () => ({ kind: 'unknown' }) }) as never,
    projects: () => undefined,
    asks: () => (flags.agenda ? store.view('git-accounts') : undefined),
    board: () => undefined,
    loops: () => undefined,
    api: async () => ({ status: 404, body: {}, headers: {} }),
    passes: new AskPasses(),
    devices: async () => [],
    rules: () => START_RULES,
    rulesMoved: () => undefined,
    audit: async () => undefined,
    ...extra,
  };
  return { ports, store, timers, flags };
}

describe('merge consent, wired', () => {
  test('a helper is refused with its lead’s callsign or id, and an unknown ferret is not a lead', async () => {
    const { consent } = mergeWiring(boot().ports);
    const sentence = async (ferret: string): Promise<string> => {
      const verdict = await consent.decide({ ...TARGET, ferret });
      return verdict.allowed ? '' : verdict.sentence;
    };
    expect(await sentence('helper-1')).toContain('fy send jonas');
    expect(await sentence('helper-2')).toContain('fy send gone');
    expect(await sentence('stranger')).toContain('could not tell');
  });

  test('with no board there is no proof the judge passed: refused, and nobody is asked', async () => {
    const world = boot();
    const verdict = await mergeWiring(world.ports).consent.decide(TARGET);
    expect(verdict).toMatchObject({ allowed: false, reason: 'unreviewed' });
    expect(verdict).toMatchObject({ sentence: expect.stringContaining('there is no board here') });
    expect(world.store.asks.size).toBe(0);
  });

  test('with Loops off every refusal stands, sends the lead to the owner, and says no word of rounds or a judge', async () => {
    const card = {
      id: 'F1',
      work: { kind: 'make', stage: 'work' },
      links: { prs: [{ url: 'https://github.com/acme/app/pull/12', mergedAt: null }] },
      effectiveTopic: null,
      owner: 'lead-1',
      assignee: null,
      parent: null,
    };
    const gate = async () => ({ unit: [{ id: 'F1' }], linking: [{ id: 'F1' }], unreadable: [] });
    const failing = async () => {
      throw new Error('disk');
    };
    const boards = {
      'only the owner merges on this machine': { card: async () => card, mergeGate: gate },
      'could not be read': { card: async () => card, mergeGate: failing },
      'there is no board here': undefined,
    };
    for (const [why, board] of Object.entries(boards)) {
      const world = boot({ board: () => board as never });
      const verdict = await mergeWiring(world.ports).consent.decide(TARGET);
      const sentence = verdict.allowed ? '' : verdict.sentence;
      expect(verdict).toMatchObject({ allowed: false, reason: 'unreviewed' });
      expect(sentence).toContain(why);
      expect(sentence).toContain('Ask the owner to merge it on GitHub.');
      expect(sentence).not.toMatch(/loop|round|judge/iu);
      expect(world.store.asks.size).toBe(0);
    }
  });

  test('passed but on no topic: the owner is asked, after the wait, with a deadline armed', async () => {
    const card = {
      id: 'F1',
      work: { kind: 'make', stage: 'work' },
      links: { prs: [{ url: 'https://github.com/acme/app/pull/12', mergedAt: null }] },
      effectiveTopic: null,
      owner: 'lead-1',
      assignee: null,
      parent: null,
    };
    const world = boot({
      board: () =>
        ({
          card: async () => card,
          mergeGate: async () => ({ unit: [{ id: 'F1' }], linking: [{ id: 'F1' }], unreadable: [] }),
        }) as never,
      loops: () => ({ judgePassed: async () => true }) as never,
    });
    const verdict = await mergeWiring(world.ports).consent.decide(TARGET);
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('F1 is on no topic') });
    expect(world.store.asks.size).toBe(1);
    expect(world.timers.filter(timer => timer.ms === 2_000)).toHaveLength(MERGE_WAIT_MS / 2_000);
    expect(world.timers.some(timer => timer.ms > MERGE_WAIT_MS)).toBe(true);
  });

  test('an agenda that is not there yet is looked for again each second, until the daemon stops', async () => {
    const world = boot();
    world.flags.agenda = false;
    mergeWiring(world.ports);
    await new Promise(done => setTimeout(done, 5));
    expect(world.timers.filter(timer => timer.ms === 1_000)).toHaveLength(120);
    const stopped = boot();
    stopped.flags.agenda = false;
    stopped.flags.stopping = true;
    mergeWiring(stopped.ports);
    await new Promise(done => setTimeout(done, 5));
    expect(stopped.timers).toEqual([]);
  });

  test('an agenda that fails to answer is tried again', async () => {
    let calls = 0;
    const world = boot({
      asks: () => {
        calls += 1;
        if (calls === 1) throw new Error('not built');
        return new StubAsksV2Store().view('git-accounts');
      },
    });
    mergeWiring(world.ports);
    await new Promise(done => setTimeout(done, 5));
    // Joined at the second look; the third is for the rows that are no longer at Ask me.
    expect(calls).toBe(3);
  });

  test('the old-grant routes resolve through Ferrets, and with Ferrets off a name is taken as an id', async () => {
    for (const ferrets of [boot().ports.ferrets, () => undefined]) {
      const { routes } = mergeWiring(boot({ ferrets }).ports);
      const answer = await routes['DELETE /v1/git-accounts/merge-grants/:ferret']({
        params: new Map([['ferret', 'lead-1']]),
      } as never);
      expect(answer.status).toBe(200);
    }
  });
});
