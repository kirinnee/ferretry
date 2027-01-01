import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { Finding, RoundRunRow, WatchRow } from '../../contract/index.ts';
import type { RoundRecord } from '../../daemon/lib/round-store.ts';
import type { DesignRecord } from '../../daemon/lib/rounds/design-store.ts';
import { RoundDetailService, type DetailDeps } from '../../daemon/lib/rounds/detail-service.ts';
import type { PendingEntry, StartIntent } from '../../daemon/lib/rounds/ledger.ts';
import { Fakes } from '../support/rounds-rig.ts';
import { ROUND, ROLE, RUN, VERDICT, WATCH, TRIP, NEEDS_TRIP, finding } from '../support/detail-facts.ts';
import { HEAD_A, HEAD_B, facts } from '../support/rounds-facts.ts';
import { world } from '../support/world.ts';

const fixture = () => {
  const fakes = new Fakes();
  fakes.head = ok(HEAD_A);
  const state = {
    run: RUN as RoundRunRow | undefined,
    round: ROUND as RoundRecord | undefined,
    findings: [] as Finding[],
    roles: [ROLE],
    starts: [] as StartIntent[],
    outbox: [] as PendingEntry[],
    recorded: undefined as { round: number; head: string; reasons: string[] } | undefined,
    watch: null as WatchRow | null,
    design: undefined as DesignRecord | undefined,
  };
  const deps: DetailDeps = {
    runs: { get: async () => state.run },
    rounds: {
      latestRound: async () => state.round,
      roundNumbers: async () => (state.round === undefined ? [] : [1, 2]),
      roundsOf: async (_task: string, generation: number) =>
        state.round?.generation === generation ? [state.round] : [],
      findings: async () => state.findings,
      rulings: async () => [],
      closedNeeds: async () => new Set(),
      verdicts: async () => [VERDICT],
      roles: async () => state.roles,
      designs: { of: async () => state.design },
    } as unknown as DetailDeps['rounds'],
    ledger: {
      starts: async () => state.starts,
      decisionOf: async (_task: string, generation: number) =>
        state.outbox.findLast(
          entry =>
            entry.generation === generation &&
            entry.terminal &&
            (entry.message.type === 'trip' || entry.message.type === 'pass' || entry.kind.startsWith('end:')),
        ),
      lastJudgement: async () => state.recorded,
    },
    board: fakes.board,
    git: fakes.git,
    ci: fakes.ci,
    ferrets: fakes.ferrets,
    limits: fakes.limits,
    nowMs: () => 10,
    watch: async () => {
      if (state.watch === null) throw new ApiError(404, 'no watch', 'not-found');
      return state.watch;
    },
  };
  return { service: new RoundDetailService(deps), deps, state, fakes };
};
const outcome = async (r: ReturnType<typeof fixture>) => (await r.service.show('F12')).judge;

describe('the read-only detail service', () => {
  test('a design review that answered is the step-back row on the card, and a designing round says who is deciding', async () => {
    const r = fixture();
    expect((await r.service.show('F12')).stepBack).toBeNull();
    r.state.round = { ...ROUND, state: 'designing' };
    r.state.design = {
      task: 'F12',
      generation: 1,
      round: 3,
      ferret: null,
      decision: null,
      invariant: null,
      why: null,
      startedAt: 1,
      headSha: 'a'.repeat(40),
      visit: 1,
      deadline: null,
      answeredAt: null,
      launchFailures: 0,
    };
    expect((await r.service.show('F12')).stepBack).toBeNull();
    expect((await outcome(r))?.outcome).toBe('waiting');
    expect(await outcome(r)).toMatchObject({ reason: 'the design reviewer is deciding: patch or redesign' });
    r.state.design = {
      task: 'F12',
      generation: 1,
      round: 3,
      ferret: 'fy-design',
      decision: 'redesign',
      invariant: 'one owner per row',
      why: 'three doors',
      startedAt: 1,
      headSha: 'a'.repeat(40),
      visit: 1,
      deadline: null,
      answeredAt: 5,
      launchFailures: 0,
    };
    expect((await r.service.show('F12')).stepBack).toEqual({
      afterRound: 3,
      decision: 'redesign',
      invariant: 'one owner per row',
      why: 'three doors',
    });
  });

  test('a decision the runner has not applied is not shown once the head moved or the visit changed; an applied one always is', async () => {
    const r = fixture();
    const answered: DesignRecord = {
      task: 'F12',
      generation: 1,
      round: 3,
      ferret: 'fy-design',
      decision: 'redesign',
      invariant: 'one owner per row',
      why: 'three doors',
      startedAt: 1,
      headSha: HEAD_A,
      visit: 3,
      deadline: null,
      answeredAt: 5,
      launchFailures: 0,
    };
    r.state.round = { ...ROUND, n: 3, state: 'designing' };
    r.state.design = answered;
    expect((await r.service.show('F12')).stepBack?.afterRound).toBe(3);
    r.fakes.head = ok(HEAD_B);
    expect((await r.service.show('F12')).stepBack).toBeNull();
    r.fakes.head = ok(HEAD_A);
    r.state.design = { ...answered, visit: 2 };
    expect((await r.service.show('F12')).stepBack).toBeNull();
    // Applied (the round closed on it): the decision is history, whatever the head is now.
    r.state.design = answered;
    r.state.round = { ...ROUND, n: 3, state: 'closed' };
    r.fakes.head = ok(HEAD_B);
    expect((await r.service.show('F12')).stepBack?.decision).toBe('redesign');
  });

  test('validates ids, preserves watch errors and never writes; watch-only and restarted generations work', async () => {
    const r = fixture();
    await expect(r.service.show('nope')).rejects.toMatchObject({ status: 400 });
    r.state.run = undefined;
    r.state.round = undefined;
    r.state.watch = WATCH;
    expect(await r.service.show('F12')).toMatchObject({ run: null, round: null, judge: null, watch: WATCH });
    r.state.run = { ...RUN, generation: 2 };
    r.state.round = ROUND;
    expect((await r.service.show('F12')).round).toBeNull();
    const failure = new RoundDetailService({
      ...r.deps,
      watch: async () => {
        throw new Error('watch read failed');
      },
    });
    await expect(failure.show('F12')).rejects.toThrow('watch read failed');
  });

  test('current judge result and why a run stopped come from the runner rules', async () => {
    const r = fixture();
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.state.run = { ...RUN, state: 'tripped', reason: 'The deadline has passed.' };
    r.state.outbox = [NEEDS_TRIP];
    r.fakes.task = facts({ deadlineMs: 5 });
    const picture = await r.service.show('F12');
    expect(picture.judge?.outcome).toBe('stop');
    r.state.outbox = [TRIP];
    expect((await r.service.show('F12')).judge?.outcome).toBe('stop');
    expect(r.fakes.started).toEqual([]);
    expect(r.fakes.ran).toEqual([]);
  });

  test('the last recorded another-round shows its round and head while an active run waits, and only then', async () => {
    const r = fixture();
    r.state.recorded = { round: 1, head: HEAD_B, reasons: ['a blocking need is open'] };
    expect(await outcome(r)).toMatchObject({
      outcome: 'another-round',
      round: 1,
      head: HEAD_B,
      reasons: ['a blocking need is open'],
      waiting: expect.any(String),
    });
    r.state.run = { ...RUN, state: 'stopped', reason: 'the lead stopped it' };
    expect((await outcome(r))?.outcome).toBe('stopped');
  });

  test('a missing task, unapproved or superseded spec, bad spec and no checkpoint each say why judgement waits', async () => {
    const r = fixture();
    r.fakes.task = undefined;
    expect(await outcome(r)).toMatchObject({ outcome: 'waiting', reason: 'the task could not be read' });
    r.fakes.task = facts({ specApproved: false });
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.task = facts({ specMarkdown: undefined });
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.task = facts({ specMarkdown: 'bad' });
    r.state.round = { ...ROUND, specDigest: r.fakes.task.specDigest ?? null };
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.task = facts();
    r.state.round = { ...ROUND, checkpoint: null };
    expect(await outcome(r)).toMatchObject({ reason: 'the round has no readable checkpoint' });
    r.state.round = { ...ROUND, headSha: null };
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.state.round = undefined;
    expect((await outcome(r))?.outcome).toBe('waiting');
  });

  test('an unreadable or moved head and unknown CI never earn a judgement', async () => {
    const r = fixture();
    r.fakes.head = err('cannot read');
    expect(await outcome(r)).toMatchObject({
      reason: 'the head of the work folder cannot be read, so nothing is judged on a head nobody can confirm.',
    });
    r.fakes.head = ok(HEAD_B);
    expect(await outcome(r)).toMatchObject({ reason: 'the head moved: waiting for its next checkpoint' });
    r.fakes.head = ok(HEAD_A);
    r.fakes.checks = { kind: 'unknown', why: 'offline' };
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.checks = { kind: 'read', checks: [] };
    r.fakes.task = facts({ size: undefined });
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.task = facts();
    r.state.roles = [];
    expect(await outcome(r)).toMatchObject({ reason: 'waiting for every reviewer seat to start' });
    let reads = 0;
    const service = new RoundDetailService({
      ...r.deps,
      git: { head: async () => (++reads === 1 ? ok(HEAD_A) : err('became unreadable')) },
    });
    expect((await service.show('F12')).judge).toMatchObject({
      reason: 'the head of the work folder cannot be read, so nothing is judged on a head nobody can confirm.',
    });
  });

  test('a git that fails outright reads like a head nobody can name: the page still opens', async () => {
    const said = async (broken: boolean) => {
      const r = fixture();
      r.fakes.head = err('no folder') as never;
      const git = broken
        ? ({
            head: async () => {
              throw new Error('git is gone');
            },
          } as unknown as DetailDeps['git'])
        : r.deps.git;
      return await new RoundDetailService({ ...r.deps, git }).show('F12');
    };
    const view = await said(true);
    expect(view.judge?.outcome).toBe('waiting');
    expect(view).toEqual(await said(false));
  });

  test('live, unlaunched, ended and over-time verifiers use the runner verify queue without stopping anyone', async () => {
    const r = fixture();
    r.state.findings = [finding({ evidence: [{ kind: 'code-reading', detail: 'needs proof' }] })];
    const intent: StartIntent = {
      task: 'F12',
      round: 2,
      slot: 'verify:fnd-1',
      visit: 3,
      generation: 1,
      role: 'verifier',
      requestId: 'verify-1',
      runtime: 'r',
      title: 'verify',
      prompt: 'verify',
      baseSha: HEAD_A,
      ferret: 'v-live',
    };
    r.state.starts = [intent, { ...intent, role: 'fixer' }, { ...intent, visit: 1 }, { ...intent, ferret: null }];
    r.fakes.standings.set('v-live', 'live');
    r.state.roles.push({ ...ROLE, role: 'verifier', ferret: 'v-live' });
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.fakes.standings.set('v-live', 'ended');
    await outcome(r);
    r.state.roles = [ROLE];
    r.fakes.standings.set('v-live', 'live');
    await outcome(r);
    r.fakes.roleMs = 1;
    await outcome(r);
    r.state.starts = [];
    expect((await outcome(r))?.outcome).toBe('waiting');
    expect(r.fakes.stopped).toEqual([]);
  });

  test('the real daemon route is read-only, schema parsed and available without Board or a watch', async () => {
    const w = await world();
    try {
      const response = await w.call('GET', '/v1/rounds/F12/detail');
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ task: 'F12', run: null, round: null, watch: null });
      expect((await w.call('GET', '/v1/rounds/nope/detail')).status).toBe(400);
    } finally {
      await w.host.stop();
    }
  });
});

test('a visit, generation or approved spec that moves during an asynchronous detail read is refused for retry', async () => {
  for (const changed of ['visit', 'generation', 'spec'] as const) {
    const r = fixture();
    const service = new RoundDetailService({
      ...r.deps,
      watch: async () => {
        if (changed === 'visit') r.state.round = { ...ROUND, rev: 1, visit: 4 };
        if (changed === 'generation') r.state.run = { ...RUN, generation: 2 };
        if (changed === 'spec') r.fakes.task = facts({ specApproved: false });
        return WATCH;
      },
    });
    await expect(service.show('F12')).rejects.toMatchObject({ status: 409 });
  }
});
