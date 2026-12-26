import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import type { Finding, RoundRunRow, WatchRow } from '../../contract/index.ts';
import type { RoundRecord } from '../../daemon/lib/round-store.ts';
import type { DesignRecord } from '../../daemon/lib/rounds/design-store.ts';
import { RoundDetailService, type DetailDeps } from '../../daemon/lib/rounds/detail-service.ts';
import type { PendingEntry } from '../../daemon/lib/rounds/ledger.ts';
import { Fakes } from '../support/rounds-rig.ts';
import { ROUND, ROLE, RUN, VERDICT, WATCH, TRIP, STALLED_TRIP } from '../support/detail-facts.ts';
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
    watch: async () => {
      if (state.watch === null) throw new ApiError(404, 'no watch', 'not-found');
      return state.watch;
    },
    ask: async () => '^A12',
  };
  return { service: new RoundDetailService(deps), deps, state, fakes };
};
const outcome = async (r: ReturnType<typeof fixture>) => (await r.service.show('F12')).judge;

describe('the read-only detail service', () => {
  test('a design review that answered is the step-back row; one that did not is nothing', async () => {
    const r = fixture();
    expect((await r.service.show('F12')).stepBack).toBeNull();
    const asked: DesignRecord = {
      task: 'F12',
      generation: 1,
      round: 3,
      ferret: null,
      decision: null,
      invariant: null,
      why: null,
      startedAt: 1,
      headSha: HEAD_A,
      visit: 1,
      deadline: null,
      answeredAt: null,
      launchFailures: 0,
    };
    r.state.design = asked;
    expect((await r.service.show('F12')).stepBack).toBeNull();
    const said = { decision: 'redesign' as const, invariant: 'one owner per row', why: 'three doors' };
    r.state.design = { ...asked, ferret: 'fy-design', ...said, answeredAt: 5 };
    expect((await r.service.show('F12')).stepBack).toEqual({ afterRound: 3, ...said });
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

  test('the recorded stop and its three choices are shown', async () => {
    const r = fixture();
    expect((await outcome(r))?.outcome).toBe('waiting');
    r.state.run = { ...RUN, state: 'tripped', reason: 'The deadline has passed.' };
    r.state.outbox = [STALLED_TRIP];
    r.fakes.task = facts({ deadlineMs: 5 });
    const picture = await r.service.show('F12');
    expect(picture.judge?.outcome).toBe('stop');
    expect(picture.breaker?.choices).toHaveLength(3);
    expect(picture.breaker?.askId).toBe('^A12');
    // the same picture for a deadline trip (the task failed, nothing held): no breaker, the judge still says why
    r.state.outbox = [TRIP];
    const failed = await r.service.show('F12');
    expect(failed.judge?.outcome).toBe('stop');
    expect(failed.breaker).toBeNull();
    expect(r.fakes.started).toEqual([]);
    expect(r.fakes.staged).toEqual([]);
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

  test('a run that goes on says what its round waits for; a task that cannot be read says so', async () => {
    const r = fixture();
    const reasonOf = async (state: RoundRecord['state'] | undefined) => {
      r.state.round = state === undefined ? undefined : { ...ROUND, state };
      const judge = await outcome(r);
      return judge !== null && 'reason' in judge ? judge.reason : undefined;
    };
    const said = [];
    for (const state of [undefined, 'building', 'reviewing', 'designing', 'judging', 'closed'] as const)
      said.push(await reasonOf(state));
    expect(new Set(said).size).toBe(6);
    expect(said.every(words => typeof words === 'string' && words.length > 0)).toBe(true);
    r.fakes.task = undefined;
    expect(await reasonOf('reviewing')).toBe('the task could not be read');
  });

  test('no verdict counts on another commit or on one nobody can read; our loop’s round names its own commit', async () => {
    const r = fixture();
    const counted = async () => (await r.service.show('F12')).verdicts.length;
    expect(await counted()).toBe(1);
    r.fakes.head = ok(HEAD_B);
    expect(await counted()).toBe(0);
    r.fakes.head = err('cannot read');
    expect(await counted()).toBe(0);
    r.fakes.git.head = async () => {
      throw new Error('no folder');
    };
    expect(await counted()).toBe(0);
    r.state.run = { ...RUN, config: { ...RUN.config, loop: 'rebuild' } };
    expect(await counted()).toBe(1);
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

test('the composed detail resolves the actual breaker agenda reference, missing item, or unavailable asks', async () => {
  for (const kind of ['found', 'missing', 'off'] as const) {
    const keys: string[] = [];
    const w = await world(undefined, {
      board: { card: async () => undefined },
      ...(kind === 'off'
        ? {}
        : {
            asks: {
              find: async ({ key }: { key: string }) => {
                keys.push(key);
                return { rows: kind === 'found' ? [{ ref: '^A71' }] : [], more: null };
              },
            },
          }),
    });
    try {
      w.db.exec(
        "INSERT INTO round_runs (task, project, lead, state, reason, config, started_at) VALUES ('F12', 'unfiled', 'fy-lead', 'tripped', 'stopped before the first round', ?, 1)",
        [JSON.stringify(RUN.config)],
      );
      w.db.exec(
        "INSERT INTO round_outbox (task, generation, round, visit, kind, terminal, recipient, message, built, created_at, done) VALUES ('F12', 1, 7, 0, 'trip', 1, 'fy-lead', ?, '{\"moved\":true}', 1, 1)",
        [JSON.stringify(STALLED_TRIP.message)],
      );
      const answer = await w.call('GET', '/v1/rounds/F12/detail');
      expect(answer).toMatchObject({ status: 200 });
      expect(answer.json).toMatchObject({ breaker: { askId: kind === 'found' ? '^A71' : null } });
      if (kind !== 'off') expect(keys).toEqual(['loops.held:F12:g1:7']);
    } finally {
      await w.host.stop();
    }
  }
});

test('a visit or generation that moves during an asynchronous detail read is refused for retry', async () => {
  for (const changed of ['visit', 'generation'] as const) {
    const r = fixture();
    const service = new RoundDetailService({
      ...r.deps,
      watch: async () => {
        if (changed === 'visit') r.state.round = { ...ROUND, rev: 1, visit: 4 };
        if (changed === 'generation') r.state.run = { ...RUN, generation: 2 };
        return WATCH;
      },
    });
    await expect(service.show('F12')).rejects.toMatchObject({ status: 409 });
  }
});
