import { describe, it } from 'bun:test';
import { isPerNeeder, providedFor } from '@ferretry/kernel/manifest';
import should from 'should';
import {
  type BoardApi,
  LOOP_RUNS_KEPT,
  readRepeats,
  repeatsSentence,
  requiredSections,
  type Task,
  type TaskId,
  type TriageRecord,
  triageDepth,
  type WorkBlock,
  workSpecOf,
} from '../../../contract/index.ts';
import { actorOf, type BoardCaller, BoardError, requireValidTask } from '../../../daemon/lib/board/index.ts';
import { boardPortFor } from '../../../daemon/lib/work/loop-run-port.ts';
import { LoopRunService, RUN_NEEDS_OWN_YES, type RunYes } from '../../../daemon/lib/work/loop-run-service.ts';
import { boardTask, NOW } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const LIMITED: BoardCaller = { kind: 'owner', via: 'limited-device' };
const CARD = 'F1' as TaskId;
const DAY = 86_400_000;
const REPEATS = 'Loop: L12\nWhen: Every Monday at 3:00 AM Pacific\nAt most: 1 a day';
const run = (n: number) => ({ card: CARD, loop: 'L12', run: `L12:r${String(n)}` }) as const;

const plan = (repeats = REPEATS, limits = '- money: $25', record: TriageRecord = triage()): string =>
  [
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it as it is [rule]' : 'something said',
      '',
    ]),
    ...(repeats === '' ? [] : ['## Repeats', repeats, '']),
    ...(limits === '' ? [] : ['## Limits', limits, '']),
  ].join('\n');

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};

/** The world, a clock a test moves, and the service with the answer to "does every run need its own yes?" a test picks. */
const setup = (yes: RunYes = 'once-per-loop', card: Partial<Task> = {}, work: Partial<WorkBlock> = {}) => {
  const world = workWorld([
    boardTask({
      id: CARD,
      askedBy: 'person',
      work: { kind: 'make', stage: 'spec', triage: triage(), topic: TOPIC, ...work },
      ...card,
    }),
  ]);
  const clock = { at: Date.parse(NOW) };
  const { names, machineId, serial } = world.ports;
  const asked: { fails: boolean; tasks: string[] } = { fails: false, tasks: [] };
  const service = new LoopRunService(
    {
      store: world.store,
      clock: { now: () => new Date(clock.at).toISOString() },
      names,
      machineId,
      serial,
      valid: requireValidTask,
      actorOf: caller => actorOf(caller, names),
    },
    world.board,
    {
      zone: 'America/Los_Angeles',
      yes,
      ask: async task => {
        if (asked.fails) throw new Error('the process ended before the question');
        asked.tasks.push(task.id);
        await world.spec.askYes(task);
      },
    },
  );
  const task = (id: string): Task => {
    const found = world.store.cards.get(id as TaskId);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  const change = (id: string, work: Partial<WorkBlock>, over: Partial<Task> = {}): void => {
    const held = task(id);
    world.store.cards.set(id as TaskId, { ...held, ...over, work: { ...held.work, ...work } });
  };
  const approve = async (markdown = plan(), by: BoardCaller = OWNER): Promise<void> => {
    await world.spec.write(CARD, { markdown }, LEAD);
    await world.spec.approve(CARD, {}, by);
  };
  return { ...world, service, clock, asked, task, change, approve, count: () => world.store.cards.size };
};

describe('the task of a loop run, with one yes for the loop', () => {
  it('should copy the approved plan, its yes and its size, under the lead of the topic, and say whose run it is', async () => {
    const world = setup();
    await world.approve();

    const made = await world.service.make(run(7));

    should(made).containEql({ version: 1, lead: 'lead', waitsForYes: false });
    const born = world.task(made.task);
    const card = world.task(CARD);
    should(born.parent).deepEqual({ id: CARD });
    should(born.assignee).equal('lead');
    should(born.owner).equal(card.owner);
    should(born.work.stage).equal('work');
    should(born.work.spec?.markdown).equal(card.work.spec?.markdown);
    should(born.work.spec?.approved).deepEqual(card.work.spec?.approved);
    should(born.work.triage).deepEqual(card.work.triage);
    should(born.work.loopRun).deepEqual({ loop: 'L12', run: 'L12:r7', card: CARD, version: 1 });
    should(card.work.stage).equal('work');
    should(card.work.loopRuns).deepEqual([{ run: 'L12:r7', task: made.task, at: NOW }]);
    should(JSON.stringify(born.history)).containEql('which the owner approved on');
    should(world.asked.tasks).deepEqual([]);
  });

  it('should make one task for a run that is asked for twice', async () => {
    const world = setup();
    await world.approve();

    const first = await world.service.make(run(7));
    const second = await world.service.make(run(7));

    should(second).deepEqual(first);
    should(world.count()).equal(2);
  });

  it('should take the new version after a change of mind, and nothing between the change and its yes', async () => {
    const world = setup();
    await world.approve();
    await world.spec.supersede(CARD, { words: 'other words', markdown: `${plan()}\n## Note\nnew\n` }, OWNER);

    should(await refusal(world.service.make(run(7)))).containEql('at spec');
    await world.spec.approve(CARD, {}, OWNER);
    const made = await world.service.make(run(7));

    should(made.version).equal(2);
    should(world.task(made.task).work.spec?.markdown).containEql('## Note');
  });
});

describe('a run is refused, and nothing is made', () => {
  const refused = async (world: ReturnType<typeof setup>, words: string, asked: object = run(7)): Promise<void> => {
    const before = world.count();
    should(await refusal(world.service.make(asked as ReturnType<typeof run>))).containEql(words);
    should(world.count()).equal(before);
  };

  it('should refuse names it cannot read, more than names, and a task that is not there', async () => {
    const world = setup();
    await world.approve();

    await refused(world, 'not one the board reads', { ...run(7), run: 'L13:r7' });
    await refused(world, 'not one the board reads', { ...run(7), markdown: 'my own text' });
    await refused(world, 'not one the board reads', { ...run(7), lead: 'someone' });
    await refused(world, 'no task', { ...run(7), card: 'F99' });
  });

  it('should refuse every yes but the owner’s', async () => {
    const world = setup();
    await world.approve();
    const { version, markdown = '' } = world.task(CARD).work.spec ?? { version: 1 };

    world.change(CARD, { spec: workSpecOf({ version, markdown, approved: { via: 'lead', at: NOW, by: 'lead' } }) });
    await refused(world, 'not approved by the owner (lead)');
    world.change(CARD, { spec: workSpecOf({ version, markdown, approved: { via: 'none', at: NOW } }) });
    await refused(world, 'not approved by the owner (none)');
    world.change(CARD, { spec: workSpecOf({ version, markdown }) });
    await refused(world, 'no approved plan');
    world.change(CARD, { spec: undefined });
    await refused(world, 'no approved plan');
  });

  it('should refuse a yes from a device that may not start ferrets, also after a lead moved the task', async () => {
    const world = setup();
    await world.approve(plan(), LIMITED);

    await refused(world, 'a device that may not start ferrets');
    await world.work.move(CARD, { stage: 'parked', reason: 'later' }, LEAD);
    await world.work.move(CARD, { stage: 'work', reason: 'again' }, LEAD);
    await refused(world, 'a device that may not start ferrets');
  });

  it('should refuse when nothing says who put the task to work', async () => {
    const world = setup();
    await world.approve();

    world.change(CARD, {}, { history: [] });

    await refused(world, 'nothing records who moved it into work');
  });

  it('should refuse a plan that says nothing of repeating, or names another loop', async () => {
    const once = setup();
    await once.approve(plan('', ''));
    await refused(once, 'does not say that it repeats');

    const other = setup();
    await other.approve(plan(REPEATS.replace('L12', 'L13')));
    await refused(other, 'is for L13, not for L12');
  });

  it('should refuse a plan with a tag that is hard to undo: it is run by hand', async () => {
    const world = setup('once-per-loop', {}, { triage: triage({ risk: { level: 'high', tags: ['prod'] } }) });
    const record = world.task(CARD).work.triage as TriageRecord;
    await world.approve(plan(REPEATS, '- money: $25', record));

    await refused(world, 'run by hand each time');
  });

  it('should refuse a task of another kind, one that is not at work, one that is a run, and one with no triage', async () => {
    const world = setup();
    await world.approve();
    const held = world.task(CARD);

    world.change(CARD, { kind: 'act' });
    await refused(world, 'only a make task');
    world.change(CARD, { kind: 'make', triage: undefined });
    await refused(world, 'no triage record');
    world.change(CARD, { triage: held.work.triage, stage: 'stalled' });
    await refused(world, 'at stalled');
    world.change(CARD, { stage: 'work', loopRun: { loop: 'L1', run: 'L1:r1', card: 'F9' as TaskId, version: 1 } });
    await refused(world, 'a run makes no runs');
  });

  it('should refuse a plan that splits, a task that waits, and one that stands on no topic', async () => {
    const world = setup();
    await world.approve();
    const held = world.task(CARD);
    const approved = held.work.spec?.approved;

    world.change(CARD, { spec: workSpecOf({ version: 1, markdown: `${plan()}\n## Plans\n- one\n`, approved }) });
    await refused(world, 'splits into several plans');
    world.store.cards.set('F5' as TaskId, boardTask({ id: 'F5' }));
    world.change(CARD, { spec: held.work.spec }, { dependsOn: [{ task: { id: 'F5' }, until: 'done-after' }] });
    await refused(world, 'waits on &F5');
    world.change(CARD, { topic: undefined }, { dependsOn: [] });
    await refused(world, 'on no topic');
  });

  it('should refuse a second run while one is open, and more in a day than the plan allows, dropped ones counted', async () => {
    const world = setup();
    await world.approve();
    const first = await world.service.make(run(7));

    world.clock.at += DAY;
    await refused(world, 'still open', run(8));
    world.change(first.task, { stage: 'done' });
    const second = await world.service.make(run(8));
    world.store.cards.delete(second.task);
    await refused(world, 'had 1 today', run(9));
    world.clock.at += DAY;
    await world.service.make(run(9));
  });

  it('should let the next run go after one that was parked, failed or dropped', async () => {
    const world = setup();
    await world.approve();
    for (const [n, stage] of (['parked', 'failed', 'dropped'] as const).entries()) {
      const made = await world.service.make(run(n + 1));
      world.change(made.task, { stage });
      world.clock.at += DAY;
    }
    should((await world.service.make(run(9))).waitsForYes).equal(false);
  });

  it('should keep a bounded list of runs', async () => {
    const world = setup();
    await world.approve();
    const old = Array.from({ length: LOOP_RUNS_KEPT }, (_, at) => ({
      run: `L12:r${String(at + 1)}`,
      task: 'F900' as TaskId,
      at: '2026-01-01T00:00:00.000Z',
    }));
    world.change(CARD, { loopRuns: old });

    await world.service.make(run(100));

    const kept = world.task(CARD).work.loopRuns ?? [];
    should(kept).have.length(LOOP_RUNS_KEPT);
    should(kept.at(-1)?.run).equal('L12:r100');
  });
});

describe('the task of a loop run, with a yes for every run', () => {
  it('should be what stands until the owner decides otherwise', () => {
    should(RUN_NEEDS_OWN_YES).equal('every-run');
  });

  it('should wait at spec, ask the owner once, hold back the next run, and go to work with the owner’s own yes', async () => {
    const world = setup('every-run');
    await world.approve();

    const made = await world.service.make(run(7));
    await world.service.make(run(7));

    should(made.waitsForYes).equal(true);
    should(world.task(made.task).work.stage).equal('spec');
    should(world.task(made.task).work.spec?.approved).equal(undefined);
    const questions = world.raised.approvals.filter(each => each.task.id === made.task);
    should(questions).have.length(1);
    should(questions[0]?.repeats).equal(undefined);
    world.clock.at += DAY;
    should(await refusal(world.service.make(run(8)))).containEql('still open');
    should(await refusal(world.spec.approve(made.task, {}, LEAD))).containEql('only the owner approves');
    await world.spec.approve(made.task, {}, OWNER);
    should(world.task(made.task).work.stage).equal('work');
    const again = await world.service.make(run(7));
    should(again.task).equal(made.task);
    should(world.raised.approvals.filter(each => each.task.id === made.task)).have.length(1);
  });

  it('should ask again after a stop between the task and its question, and make no second task', async () => {
    const world = setup('every-run');
    await world.approve();
    world.asked.fails = true;
    await should(world.service.make(run(7))).be.rejectedWith(/before the question/u);
    should(world.count()).equal(2);

    world.asked.fails = false;
    const made = await world.service.make(run(7));

    should(world.count()).equal(2);
    should(world.asked.tasks).deepEqual([made.task]);
  });
});

describe('a plan that repeats', () => {
  it('should always be the owner’s to approve, and say how often and how much before the yes', async () => {
    const world = setup('once-per-loop', { askedBy: 'agent' });

    const answer = await world.spec.write(CARD, { markdown: plan() }, LEAD);

    should(answer.approval.approver).equal('owner');
    should(world.raised.approvals[0]?.repeats).equal(
      'This plan REPEATS (L12): Every Monday at 3:00 AM Pacific. At most 1 run a day, up to $25 a run, so up to $25 a day.',
    );
  });

  it('should not be written when it does not read, or when the task is no make task', async () => {
    const world = setup();
    should(await refusal(world.spec.write(CARD, { markdown: plan(REPEATS, '') }, LEAD))).containEql('money line');
    const act = triage({ kind: 'find-out' });
    world.change(CARD, { kind: 'find-out', triage: act });
    should(await refusal(world.spec.write(CARD, { markdown: plan(REPEATS, '- money: $25', act) }, LEAD))).containEql(
      'cannot repeat',
    );
  });

  it('should read the strict form only', () => {
    const problems = (repeats: string, limits = '- money: $25'): string => {
      const read = readRepeats(plan(repeats, limits));
      return read.ok ? '' : read.error.join('; ');
    };
    should(readRepeats(plan())).deepEqual({
      ok: true,
      value: { loop: 'L12', when: 'Every Monday at 3:00 AM Pacific', perDay: 1, usd: 25 },
    });
    should(problems(`${REPEATS}\nand more when needed`)).containEql('does not read');
    should(problems(`${REPEATS}\nLoop: L13`)).containEql('does not read');
    should(problems(`${REPEATS} <!-- 9 a day -->`)).containEql('does not read');
    should(problems(`\`\`\`\n${REPEATS}\n\`\`\``)).containEql('does not read');
    should(problems(`${REPEATS}\n\n## Repeats\n`)).containEql('more than once');
    should(problems(REPEATS.replace('L12', 'nightly'))).containEql('names no loop');
    should(problems(REPEATS.replace('Every Monday at 3:00 AM Pacific', 'x'.repeat(201)))).containEql('when it runs');
    should(problems(REPEATS.replace('1 a day', '25 a day'))).containEql('from 1 to 24');
    should(problems(REPEATS.replace('1 a day', 'as needed'))).containEql('from 1 to 24');
    for (const limits of ['', '- money: 25', '- money: $0', '- money: $5\n- money: $9', '- money: $5\n\nmoney: $9'])
      should(problems(REPEATS, limits)).containEql('money line');
  });

  it('should multiply the money by the runs of a day', () => {
    should(repeatsSentence({ loop: 'L3', when: 'Every 8 hours.', perDay: 3, usd: 2.5 })).equal(
      'This plan REPEATS (L3): Every 8 hours. At most 3 runs a day, up to $2.50 a run, so up to $7.50 a day.',
    );
  });
});

describe('who is handed the operation', () => {
  const settle = async <T>(work: () => Promise<T>) => ({ ok: true as const, value: await work() });
  const api = { work: { windowEnded: async () => undefined } } as unknown as BoardApi;
  const answer = { task: 'F2' as TaskId, version: 1, lead: 'lead', waitsForYes: true };
  const portOf = (id: string, given = api): BoardApi =>
    providedFor(boardPortFor(given, { make: async () => answer }, settle), {
      id,
      permissions: {},
      ownedSecretReferences: () => new Set<string>(),
    }) as BoardApi;

  it('should be Loops alone: every other plugin has the board without it', async () => {
    should(isPerNeeder(boardPortFor(api, { make: async () => answer }, settle))).equal(true);
    should(await portOf('loops').work?.loopRun?.(run(7))).deepEqual({ ok: true, value: answer });
    for (const id of ['pulls', 'tidy', 'accounts', 'board', 'kernel'])
      should(portOf(id).work?.loopRun).equal(undefined);
    should(portOf('loops', {} as BoardApi).work).equal(undefined);
  });
});
