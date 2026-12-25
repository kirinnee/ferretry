import { describe, expect, test } from 'bun:test';
import { type LoopNow as LoopNowRow, LoopNowSchema } from '@ferretry/plugin-board/contract';
import { DEFAULT_ROUND_CAP, type RoundRunConfig } from '../../contract/index.ts';
import { endedNow, LoopNow } from '../../daemon/lib/rounds/loop-now.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { HEAD_A } from '../support/rounds-facts.ts';
import { CONFIG, NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';
import { world } from '../support/world.ts';

const DAY = 24 * 60 * 60_000;

const nowOf = (r: Rig) =>
  new LoopNow({
    runs: r.runs,
    rounds: r.rounds,
    ferrets: r.fakes.ferrets,
    limits: r.fakes.limits,
    nowMs: () => r.fakes.now,
    warn: (what, detail) => r.fakes.warnings.push(`${what} ${JSON.stringify(detail)}`),
  });

/** What is said of the one run, checked against the Board's own schema. */
const said = async (r: Rig): Promise<LoopNowRow['now'] | undefined> => {
  const [row, ...more] = await nowOf(r).all();
  expect(more).toEqual([]);
  return row === undefined ? undefined : LoopNowSchema.parse(row).now;
};
const working = (role: string, ferrets: readonly string[], round = 1) => ({
  kind: 'working',
  round,
  of: DEFAULT_ROUND_CAP,
  role,
  ferrets: [...ferrets],
});
const setRound = async (r: Rig, set: string, n = 1) => await r.w.db.exec(`UPDATE rounds SET ${set} WHERE n = ${n}`);

describe('where a loop is now, read from its rows', () => {
  test('before its first round it has begun, with its generation and the moment it was read', async () => {
    const r = await rig();
    expect(await nowOf(r).all()).toEqual([
      { task: 'F12', generation: 1, loop: 'today', at: new Date(r.fakes.now).toISOString(), now: { kind: 'began' } },
    ] as never);
  });

  test('a builder works, and when it has ended the plan’s checks run on what it left', async () => {
    const r = await rig();
    await r.ticks(2);
    const builder = r.fakes.ferretOf(1, 'builder');
    expect(await said(r)).toEqual(working('builder', [builder]) as never);
    r.fakes.end(builder);
    expect(await said(r)).toEqual(working('checks', []) as never);
  });

  test('an open seat says what it waits for: the gate, a free place, or nothing when it may start', async () => {
    const r = await rig();
    await r.ticks(1);
    expect(await said(r)).toEqual(working('builder', []) as never);
    r.fakes.gateRefusal = 'the owner halted the loops';
    expect(await said(r)).toEqual({
      ...working('builder', []),
      waitsFor: 'the loops to go on (the owner halted the loops)',
    } as never);
    r.fakes.gateRefusal = undefined;
    r.fakes.ceiling = { machine: 0, project: 4 };
    expect(await said(r)).toEqual({
      ...working('builder', []),
      waitsFor: 'a free place for one more ferret',
    } as never);
  });

  test('the places are counted by living ferrets: an ended one frees its place, one of another project fills only the machine', async () => {
    const r = await rig();
    await r.ticks(1);
    const other = (ferret: string) =>
      r.w.db.exec(
        `INSERT INTO round_roles (task, round, ferret, role, lead, started_at, generation, slot, visit) VALUES ('F12', 9, '${ferret}', 'reviewer', 'fy-lead', 1, 1, '', 1)`,
      );
    await other('fy-gone');
    await other('fy-here');
    r.fakes.standings.set('fy-here', 'live');
    r.fakes.ceiling = { machine: 2, project: 2 };
    expect(await said(r)).toEqual(working('builder', []) as never);
    r.fakes.ceiling = { machine: 2, project: 1 };
    expect(await said(r)).toMatchObject({ waitsFor: 'a free place for one more ferret' });
    await r.w.db.exec(`INSERT INTO round_runs (task, project, lead, state, reason, config, started_at, ended_at)
      VALUES ('F9', 'elsewhere', 'fy-lead', 'stopped', NULL, '${JSON.stringify(CONFIG)}', 1, ${-DAY})`);
    await r.w.db.exec("UPDATE round_roles SET task = 'F9' WHERE ferret = 'fy-here'");
    expect(await said(r)).toEqual(working('builder', []) as never);
  });

  test('the reviewers who have not spoken on this visit read; when all have, nobody is named', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    expect(await said(r)).toEqual(working('reviewer', [reviewer]) as never);
    await review(r, reviewer, 1, HEAD_A, 'ready');
    expect(await said(r)).toEqual(working('reviewer', []) as never);
    await setRound(r, 'visit = visit + 1');
    expect(await said(r)).toEqual(working('reviewer', [reviewer]) as never);
  });

  test('a verifier reads like a reviewer, and a quick fixer is named as what it is', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await review(r, reviewer, 1, HEAD_A, 'ready', [
      { ...NEED, evidence: [{ kind: 'code-reading', detail: 'looks off' }] },
    ]);
    await r.ticks(1);
    const verifier = r.fakes.ferretOf(1, 'verify-fnd-1');
    expect(await said(r)).toEqual(working('reviewer', [verifier]) as never);
    await r.w.db.exec(`UPDATE round_roles SET role = 'fixer', slot = 'quick-fix' WHERE ferret = '${verifier}'`);
    expect(await said(r)).toEqual(working('quick-fix', [verifier]) as never);
  });

  test('in judgement it waits for CI, and without a repository the judge has it', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await setRound(r, "state = 'judging'");
    expect(await said(r)).toEqual(working('checks', []) as never);
    const { repo: _repo, branch: _branch, ...local } = CONFIG;
    await r.w.db.exec(`UPDATE round_runs SET config = '${JSON.stringify(local)}'`);
    expect(await said(r)).toEqual(working('judge', []) as never);
  });

  test('a step back names the design reviewer of this visit only', async () => {
    const r = await rig();
    const seat = await toReviewing(r, HEAD_A);
    await setRound(r, "state = 'designing'");
    expect(await said(r)).toEqual(working('redesign', []) as never);
    await r.w.db.exec(`UPDATE round_roles SET role = 'design-reviewer' WHERE ferret = '${seat}'`);
    expect(await said(r)).toEqual(working('redesign', [seat]) as never);
    await setRound(r, 'visit = visit + 1');
    expect(await said(r)).toEqual(working('redesign', []) as never);
  });

  test('rounds are counted as the limit counts them: a closed one counts, a missed one does not, a restart begins at 1', async () => {
    const r = await rig();
    await toReviewing(r, HEAD_A);
    await setRound(r, "state = 'closed', missed = 0");
    expect(await said(r)).toEqual(working('builder', [], 2) as never);
    await setRound(r, 'missed = 1');
    expect(await said(r)).toEqual(working('builder', [], 1) as never);
    await setRound(r, 'missed = 0');
    await r.rounds.openRound('open-2', { task: 'F12', n: 2, startedAt: r.fakes.now, generation: 1 });
    expect(await said(r)).toEqual(working('builder', [], 2) as never);
    await r.w.db.exec('UPDATE round_runs SET generation = 2');
    expect(await said(r)).toEqual({ kind: 'began' });
  });

  test('past the limit no last round is named: never “round 7 of 6”, never “round 7 of 7”', async () => {
    const r = await rig();
    for (let n = 1; n <= DEFAULT_ROUND_CAP + 1; n += 1) {
      await r.rounds.openRound(`open-${n}`, { task: 'F12', n, startedAt: r.fakes.now, generation: 1 });
      if (n <= DEFAULT_ROUND_CAP) await setRound(r, "state = 'closed', missed = 0", n);
    }
    const now = await said(r);
    expect(now).toMatchObject({ round: DEFAULT_ROUND_CAP + 1 });
    expect(now).not.toHaveProperty('of');
  });
});

describe('every end is told', () => {
  test('a stop is named for a day and then not at all', async () => {
    const r = await rig();
    await r.ticks(2);
    const run = await r.run();
    if (run === undefined) throw new Error('no run');
    await r.runner.stopRun(run, 'the lead changed the plan');
    const ended = { kind: 'ended', how: 'stopped', words: 'The loop was stopped: the lead changed the plan' };
    expect(await said(r)).toEqual(ended as never);
    r.fakes.advance(DAY);
    expect(await said(r)).toEqual(ended as never);
    r.fakes.advance(1);
    expect(await said(r)).toBeUndefined();
  });

  test('a task moved on by hand ends the loop at its next look', async () => {
    const r = await rig();
    await r.ticks(2);
    r.fakes.task = { ...r.fakes.task, stage: 'built' } as never;
    await r.ticks(1);
    expect(await said(r)).toEqual({
      kind: 'ended',
      how: 'stopped',
      words: 'The task was moved on by hand, outside the loop.',
    });
  });

  test('each end in words without ids: a pass, a question to the owner, the deadline, a stop with no reason', () => {
    const how = (state: string, reason: string | null) => endedNow({ state: state as never, reason });
    expect(how('passed', `passed on ${HEAD_A}`)).toEqual({ kind: 'ended', how: 'passed', words: 'The loop passed.' });
    expect(how('tripped', 'The round limit is used up. (round-cap)')).toEqual({
      kind: 'ended',
      how: 'asked',
      words: 'The round limit is used up.',
    });
    expect(how('tripped', null)).toMatchObject({ how: 'asked', words: 'The loop stopped and waits for your answer.' });
    expect(how('tripped', 'The deadline has passed.')).toEqual({
      kind: 'ended',
      how: 'stopped',
      words: 'The deadline has passed.',
    });
    expect(how('stopped', null)).toEqual({ kind: 'ended', how: 'stopped', words: 'The loop was stopped.' });
    const long = how('stopped', 'x'.repeat(900));
    expect(long.kind === 'ended' && long.words.length).toBe(300);
  });
});

describe('telling the Board at once', () => {
  test('only a change is told, an end too; a new listener hears everything once, and one that left hears nothing', async () => {
    const r = await rig();
    const now = nowOf(r);
    await now.look();
    const heard: string[] = [];
    const stop = now.subscribe(row => heard.push(row.now.kind));
    await now.look();
    await now.look();
    expect(heard).toEqual(['began']);
    await r.ticks(2);
    await now.look();
    const run = await r.run();
    if (run !== undefined) await r.runner.stopRun(run, 'enough');
    await now.look();
    expect(heard).toEqual(['began', 'working', 'ended']);
    r.fakes.advance(DAY + 1);
    await now.look();
    const late: string[] = [];
    now.subscribe(row => late.push(row.now.kind));
    stop();
    await r.w.db.exec(`UPDATE round_runs SET ended_at = ${r.fakes.now}`);
    await now.look();
    expect([heard.length, late]).toEqual([3, ['ended']]);
  });

  test('a listener that fails is told again at the next look, and a store that cannot be read tells nothing and says so', async () => {
    const r = await rig();
    const now = nowOf(r);
    let broken = true;
    const heard: string[] = [];
    now.subscribe(row => {
      if (broken) throw new Error('the Board is busy');
      heard.push(row.now.kind);
    });
    await now.look();
    expect(r.fakes.warnings.at(-1)).toContain('the Board is busy');
    broken = false;
    await now.look();
    expect(heard).toEqual(['began']);
    const down = new LoopNow({
      ...(now as unknown as { deps: ConstructorParameters<typeof LoopNow>[0] }).deps,
      runs: { ...r.runs, endedSince: async () => Promise.reject(new Error('db down')) } as never,
    });
    down.subscribe(row => heard.push(row.now.kind));
    await down.look();
    expect(heard).toHaveLength(1);
    expect(r.fakes.warnings.at(-1)).toContain('db down');
    await expect(down.all()).rejects.toThrow('db down');
  });

  test('the daemon half answers board.loop-now with a source for each loop, and a run is named by its own alone', async () => {
    const w = await world();
    const sources = w.contribution('board.loop-now') as { id: string; item: LoopNow }[];
    const named = async () =>
      await Promise.all(
        sources.map(async ({ id, item }) => [id, (await item.all()).map(row => `${row.task} ${row.loop}`)]),
      );
    expect(await named()).toEqual([
      ['loops', []],
      ['rebuild', []],
    ]);
    const runs = new RunStore(new LoopsStore(w.db), w.db);
    const start = async (task: string, config: RoundRunConfig) =>
      await runs.start('fy-lead', task, { task, project: 'unfiled', lead: 'fy-lead', config, at: Date.now() });
    await start('F1', CONFIG);
    await start('F2', { ...CONFIG, loop: 'rebuild' });
    expect(await named()).toEqual([
      ['loops', ['F1 today']],
      ['rebuild', ['F2 rebuild']],
    ]);
    await w.host.stop();
  });
});
