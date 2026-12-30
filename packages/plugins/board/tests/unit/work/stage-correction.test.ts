import { describe, expect, test } from 'bun:test';
import {
  type CardStage,
  type PrLink,
  type Task,
  type TaskId,
  type WorkBlock,
  specApproved,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardError } from '../../../daemon/lib/board/index.ts';
import { mergedAll } from '../../../daemon/lib/work/github-moves.ts';
import { correctedWork, roadTo } from '../../../daemon/lib/work/stage-correction.ts';
import { leaveNote } from '../../../daemon/lib/work/owner-go.ts';
import { isDeed, yesThatCounts } from '../../../daemon/lib/work/his-yes.ts';
import { lastStepBack, standsAt, wentBackOf } from '../../../daemon/lib/work/step-back.ts';
import { AGENT_ASK, DIRECTORY, NOW } from '../../support/board.ts';
import { APPROVED_SPEC, workTask, workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * "The board is wrong": a ferret says where a task really stands (the owner, 2026-12-26). Every row that has to be refused has one beside it
 * that has to go: a wall too many is what the owner complained about.
 *
 * Since 29 Dec 2026 a LEAD is refused nothing: `say` is the lead's move, and `no` the same move of a helper that only holds the card.
 */
const ID = 'F1' as TaskId;
const LEAD = { kind: 'ferret', ferret: 'lead' } as const;
const HELPER = { kind: 'ferret', ferret: 'child' } as const;
const OWNER = { kind: 'owner' } as const;
const WHY = 'the board was wrong';
const minute = (count: number): string => new Date(Date.parse(NOW) + count * 60_000).toISOString();
const BEFORE = ['triage', 'discovery', 'spec', 'plans'] as const;
/** A task the owner asked for: they are the one whose yes its plan needs. */
const HIS = { ask: { text: 'paint it', source: 'owner' as const }, askedBy: 'person' as const };
const PLAN = (goal = 'it is said') => workSpecOf({ version: 1, markdown: `## Goal\n\n${goal}\n` });

/** A board whose clock goes on a minute with every look, so that before and after can be told apart. */
const world = (work: Partial<WorkBlock>, over: Partial<Task> = {}, options: Parameters<typeof workWorld>[1] = {}) => {
  const made = workTask(
    { triage: triage(), ...work },
    { id: ID, owner: 'lead', assignee: 'lead', title: 'Paint the shed', ask: AGENT_ASK, askedBy: 'agent', ...over },
  );
  const w = workWorld([made], { topicsOff: true, helpers: DIRECTORY, ...options });
  let at = 0;
  const now = (): string => {
    at += 1;
    return minute(at);
  };
  Object.assign(w.ports.clock, { now });
  const say = async (
    stage: CardStage,
    reason: string | undefined = WHY,
    who: Parameters<typeof w.work.move>[2] = LEAD,
  ) => await w.work.move(ID, { stage, reason }, who);
  const hold = (assignee: string) => {
    w.store.cards.set(ID, { ...task(), assignee });
  };
  /** A helper holds the card and says it: the sentence it is refused with. */
  const no = async (stage: CardStage, reason?: string): Promise<string> => {
    const before = task().assignee ?? 'lead';
    hold('child');
    try {
      await say(stage, reason, HELPER);
    } catch (error) {
      if (error instanceof BoardError) return error.message;
      throw error;
    } finally {
      hold(before);
    }
    throw new Error(`the move to ${stage} was not refused`);
  };
  const task = (): Task => {
    const found = w.store.cards.get(ID);
    if (found === undefined) throw new Error('the task is gone');
    return found;
  };
  /** The lead says it and is refused all the same: what stays a no for everybody. */
  const wall = async (stage: CardStage): Promise<string> =>
    await say(stage).then(
      () => {
        throw new Error(`the move to ${stage} was not refused`);
      },
      (error: Error) => error.message,
    );
  /** What the Board writes once it found the owner's own words. */
  const taken = () => {
    const at = { seq: (task().history.at(-1)?.seq ?? 0) + 1, at: now(), actor: { kind: 'daemon' }, type: 'note' };
    const line = { ...at, text: leaveNote('just do it, no plan') };
    w.store.cards.set(ID, { ...task(), history: [...task().history, line] } as never);
  };
  return { ...w, say, no, wall, taken, task, stage: () => task().work.stage };
};

describe('forward and back, with one command', () => {
  test('to any stage before work, from any other, forward and back', async () => {
    for (const from of [...BEFORE, 'parked'] as const)
      for (const to of ['triage', 'discovery', 'spec', 'parked'] as const) {
        if (from === to) continue;
        const w = world({ stage: from });
        await w.say(to);
        expect(`${from} ${w.stage()}`).toBe(`${from} ${to}`);
      }
  });

  test('back from built and done, and the story says who and why', async () => {
    for (const from of ['built', 'done'] as const) {
      const w = world({ stage: from, spec: APPROVED_SPEC });
      await w.say('work', 'the wrong folder');
      expect(w.stage()).toBe('work');
      expect(w.task().history.at(-1)).toMatchObject({
        type: 'staged',
        from,
        to: 'work',
        reason: 'the wrong folder',
        actor: { kind: 'ferret', ferret: 'lead' },
      });
      expect(wentBackOf(w.task()).wentBack).toBe('Moved back by lead: the wrong folder');
      await w.say('built');
      expect(wentBackOf(w.task())).toEqual({});
    }
  });

  test('done from work goes through built, each a line of its own', async () => {
    const w = world({ stage: 'work', spec: APPROVED_SPEC });
    await w.say('done');
    expect(w.task().history.flatMap(event => (event.type === 'staged' ? [event.to] : []))).toEqual(['built', 'done']);
  });

  test('a jump and a step back say why; the ordinary next step need not', async () => {
    expect(await world({ stage: 'work', spec: APPROVED_SPEC }).no('triage', ' ')).toContain('--reason');
    expect(await world({ stage: 'spec', spec: APPROVED_SPEC }).no('done', '')).toContain('--reason');
    const w = world({ stage: 'spec', spec: APPROVED_SPEC });
    await w.work.move(ID, { stage: 'work' }, LEAD);
    expect(w.stage()).toBe('work');
    // A lead without a reason goes too, and reads that it gave none.
    expect((await w.work.move(ID, { stage: 'triage' }, LEAD)).next).toBe('Moved without a reason.');
  });

  test('the stage it has already is no error, and nothing is written', async () => {
    const w = world({ stage: 'work' });
    const before = w.task();
    expect((await w.say('work')).next).toContain('already');
    expect(w.task()).toBe(before);
  });

  test('a lead whose helper holds the task of somebody else may say it; a stranger may not', async () => {
    const over = { owner: 'other', assignee: 'child' };
    const w = world({ stage: 'work', spec: APPROVED_SPEC }, over, { helpers: DIRECTORY });
    await expect(w.say('spec', WHY, { kind: 'ferret', ferret: 'stranger' })).rejects.toThrow('only the owner');
    await w.say('spec');
    expect(w.stage()).toBe('spec');
    // That is for this one command: the triage and the yes stay with the task's own side.
    await expect(w.work.triage(ID, { triage: triage() }, LEAD)).rejects.toThrow('only the owner');
  });

  test('with a request id, the whole way is said once', async () => {
    const w = world({ stage: 'work', spec: APPROVED_SPEC });
    const once = async () => await w.work.move(ID, { stage: 'done', reason: WHY }, LEAD, 'r1');
    await once();
    const lines = w.task().history.length;
    await once();
    expect(w.task().history).toHaveLength(lines);
  });
});

describe('what is only written down', () => {
  const noted = (
    work: Partial<WorkBlock>,
    stage: CardStage,
    facts: Parameters<typeof correctedWork>[3] = {},
  ): string => {
    const decided = correctedWork(workTask(work), { stage, reason: WHY }, NOW, facts);
    if (!decided.ok) throw new Error(decided.error.message);
    return decided.value.notes.join('; ');
  };
  const wait = [{ ref: { id: 'F9' as TaskId } }];

  test('an open wait, by its name', () => {
    expect(noted({ stage: 'spec', triage: triage(), spec: APPROVED_SPEC }, 'work', { waiting: wait })).toContain('&F9');
  });

  test('open questions, a scoping, a mitigation', () => {
    const asked = triage({
      discovery: { inquiry: 'debug' } as never,
      assumptions: [{ text: 'the paint is dry', blocking: true }] as never,
    });
    expect(noted({ stage: 'triage', triage: asked }, 'spec')).toContain('one question of its discovery is open');
    const holds = { mitigation: wait.map(each => each.ref), scoping: [{ id: 'F8' as TaskId }], fanned: [] };
    expect(noted({ stage: 'triage', triage: triage() }, 'spec', { holds })).toMatch(/F8.*F9/u);
  });

  test('two open questions, a discovery that did not end clear, a plan that splits', () => {
    const asked = (texts: readonly string[]) =>
      triage({
        discovery: { inquiry: 'debug' } as never,
        assumptions: texts.map(text => ({ text, blocking: true })) as never,
      });
    expect(noted({ stage: 'triage', triage: asked(['dry', 'red']) }, 'spec')).toContain(
      '2 questions of its discovery are open',
    );
    expect(noted({ stage: 'triage', triage: asked([]) }, 'spec')).toContain('its discovery has not ended clear');
    const spec = workSpecOf({
      version: 1,
      markdown: '## Goal\n\nit is said\n\n## Plans\n\n1. the door\n2. the roof\n',
      approved: { via: 'owner', at: NOW, by: 'owner' },
    });
    expect(noted({ stage: 'spec', triage: triage(), spec }, 'work')).toContain('no plans of their own');
  });

  test('nobody triaged it: it may stand at its plan, and its first triage is written there', async () => {
    const w = world({ stage: 'triage', triage: undefined });
    expect((await w.say('spec')).next).toContain('nobody triaged it yet');
    await w.work.triage(ID, { triage: triage() }, LEAD);
    expect(w.stage()).toBe('spec');
    expect(w.task().work.triage?.size).toBe('small');
  });

  test('a wrong record beside a right move: the move stands, the record is left out', () => {
    expect(
      correctedWork(
        workTask({ stage: 'spec', triage: triage() }),
        { stage: 'discovery', reason: WHY, discovery: { settle: ['x'], add: [] } },
        NOW,
      ),
    ).toMatchObject({ ok: true, value: { notes: [expect.stringContaining('was not written')] } });
  });

  test('both lists of assumptions together: a settled one stays settled, blocking when either says so', () => {
    const work = {
      stage: 'discovery' as const,
      triage: triage({
        assumptions: [
          { text: 'a', blocking: true },
          { text: 'b', blocking: false },
        ] as never,
      }),
      discovery: { outcome: null, assumptions: [{ text: 'a', blocking: false, status: 'settled' }] } as never,
    };
    const decided = correctedWork(workTask(work), { stage: 'spec', reason: WHY }, NOW);
    expect(decided.ok && decided.value.work.discovery?.assumptions).toEqual([
      { text: 'a', blocking: true, status: 'settled' },
      { text: 'b', blocking: false, status: 'open' },
    ] as never);
  });
});

/** Every stage a task can stand at, the side ones by what they left. */
const STARTS: readonly (readonly [string, Partial<WorkBlock>, Partial<Task>?])[] = [
  ...BEFORE.map(stage => [stage, { stage }] as const),
  ...(['triage', 'spec'] as const).flatMap(resumeTo =>
    (['parked', 'stalled'] as const).map(stage => [`${stage} from ${resumeTo}`, { stage, resumeTo }] as const),
  ),
  ['failed', { stage: 'failed' }],
  ['failed at work', { stage: 'failed', resumeTo: 'work' }],
];

describe('a lead is refused nothing', () => {
  test('from every stage to work, built and done with no yes: it goes, says so, and nothing is approved by it', async () => {
    for (const [name, work] of STARTS)
      for (const to of ['work', 'built', 'done'] as const) {
        const w = world({ spec: PLAN(), ...work });
        expect(`${name}: ${(await w.say(to)).next ?? ''}`).toContain(
          `${name}: Moved without the owner’s yes to its plan`,
        );
        expect(`${name} ${w.stage()}`).toBe(`${name} ${to}`);
        expect(w.task().work.spec?.approved).toBeUndefined();
        expect(specApproved(w.task().work)).toBe(false);
        expect(yesThatCounts(w.task(), 'work')).toBeUndefined();
      }
  });

  test('a yes that was used, a stop of its loop, open parts, a proof: named, one line', async () => {
    const act = { kind: 'act' as const, triage: triage({ kind: 'act' }), spec: APPROVED_SPEC };
    const again = world({ ...act, stage: 'done' });
    expect((await again.say('work')).next).toBe('Moved without a new yes from the owner.');
    expect(again.task().work.spec?.approved).toBeUndefined();
    const hold = { by: 'rounds', ask: 'A9', words: 'six rounds and no pass', since: NOW } as never;
    const held = world({ stage: 'stalled', resumeTo: 'work', spec: APPROVED_SPEC, ownerHold: hold });
    expect((await held.say('work')).next).toContain('the owner’s answer to the stop of its loop (six rounds');
    expect(held.task().work.ownerHold).toBeUndefined();
    const decided = correctedWork(
      workTask({ stage: 'built', triage: triage(), spec: APPROVED_SPEC }),
      { stage: 'done', reason: WHY },
      NOW,
      { leads: true, parts: [{ ref: { id: 'F9' as TaskId } }] },
    );
    expect(decided.ok && decided.value.without).toEqual(['the end of its own part &F9']);
    expect((await world({ stage: 'built', spec: APPROVED_SPEC }).say('proven')).next).toContain('the proof');
  });

  test('its own drop: back to work, and the yes of before stays behind', async () => {
    const history = [
      { seq: 1, at: NOW, actor: { kind: 'daemon' }, type: 'created', laneId: 'new' },
      { seq: 2, at: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'dropped', reason: 'no' },
    ] as never;
    const w = world({ stage: 'dropped', spec: APPROVED_SPEC }, { dropped: { reason: 'no', at: NOW }, history });
    // For a helper that is over: said by the rule itself, because its move goes by the plan first.
    const helper = correctedWork(w.task(), { stage: 'work', reason: WHY }, NOW, {});
    expect(helper.ok ? '' : helper.error.message).toContain('was dropped, and what was agreed about it is over');
    expect((await w.say('work')).next).toContain('Moved without a new yes from the owner');
    expect(w.task()).toMatchObject({ dropped: null, work: { stage: 'work' } });
    expect(w.task().work.spec?.approved).toBeUndefined();
  });

  test('nobody triaged it: it goes and says so', async () => {
    const w = world({ stage: 'triage', triage: undefined });
    expect((await w.say('work')).next).toMatch(/without a triage, and without a plan the owner said yes to/u);
    expect(w.stage()).toBe('work');
  });

  test('it says no reason: it goes, and the story says that none was given', async () => {
    const w = world({ stage: 'failed', resumeTo: 'work', spec: APPROVED_SPEC });
    expect((await w.work.move(ID, { stage: 'work' }, LEAD)).next).toContain('Moved without a reason');
    expect(w.stage()).toBe('work');
  });

  test('words it takes for the owner’s and nobody finds: it goes, and says that they were not found', async () => {
    const w = world({ stage: 'spec', spec: PLAN() });
    const { next } = await w.say('work', 'the owner said "just do it"');
    expect(next).toContain('without the owner’s own word (what the reason quotes was not found)');
    expect(w.task().work.spec?.approved).toBeUndefined();
  });

  test('the question about its plan cannot be taken back just now: it goes all the same', async () => {
    const w = world({ stage: 'spec', spec: PLAN() }, {}, { openFails: 'asks is down' });
    expect((await w.say('work')).next).toContain('Moved without the owner’s yes to its plan');
    expect(w.stage()).toBe('work');
  });

  test('what stays a no: what the owner dropped, what a newer task replaced, a stage the task cannot have', async () => {
    const refused = async (w: ReturnType<typeof world>, to: CardStage) => await w.wall(to);
    expect(await refused(world({ stage: 'superseded' }), 'work')).toContain('newer task');
    const act = { kind: 'act' as const, triage: triage({ kind: 'act' }), spec: APPROVED_SPEC };
    expect(await refused(world({ ...act, stage: 'work' }), 'built')).toContain('milestones of a make task');
    const history = [{ seq: 1, at: NOW, actor: { kind: 'owner' }, type: 'dropped', reason: 'no' }] as never;
    const his = world({ stage: 'dropped' }, { dropped: { reason: 'no', at: NOW }, history });
    expect(await refused(his, 'work')).toContain('the owner dropped');
  });
});

describe('no yes that counts: a helper is refused from every stage, and the nearest true one is named', () => {
  for (const [name, work] of STARTS)
    for (const to of ['work', 'built', 'done'] as const)
      test(`${name} to ${to}`, async () => {
        const w = world(work);
        expect(await w.no(to)).toMatch(/has no approved spec.*(?:at spec: fy task stage F1 spec|$)/u);
        expect(w.stage()).toBe(work.stage as CardStage);
      });

  test('beside them, what goes: an approved plan, from every one of them', async () => {
    for (const [name, work] of STARTS)
      for (const to of ['work', 'built', 'done'] as const) {
        const w = world({ ...work, spec: APPROVED_SPEC });
        await w.say(to);
        expect(`${name} ${w.stage()}`).toBe(`${name} ${to}`);
      }
  });

  test('tiny, a mitigation, a find-out that has its answer', async () => {
    const goes = async (work: Partial<WorkBlock>, to: CardStage) => {
      const w = world({ stage: 'triage', ...work });
      await w.say(to);
      expect(w.stage()).toBe(to);
      return w.task();
    };
    await goes({ triage: triage({ size: 'tiny', quick: true }) }, 'done');
    await goes(
      { kind: 'act', triage: triage({ kind: 'act' }), origin: { kind: 'mitigation', of: 'F7' as TaskId } },
      'work',
    );
    await goes({ kind: 'find-out', triage: triage({ kind: 'find-out' }) }, 'done');
  });

  test('a mitigation that cannot be undone keeps its plan, a find-out does not begin without one', async () => {
    const act = triage({ kind: 'act', risk: { level: 'high', tags: ['data'] } });
    expect(
      await world({ stage: 'triage', kind: 'act', triage: act, origin: { kind: 'mitigation', of: 'F7' as TaskId } }).no(
        'work',
      ),
    ).toContain('no approved spec');
    expect(
      await world({ stage: 'triage', kind: 'find-out', triage: triage({ kind: 'find-out' }) }).no('work'),
    ).toContain('no approved spec');
  });

  test('his own ask that nobody triaged keeps the no, and it asks its lead', async () => {
    const w = world(
      { stage: 'triage', triage: undefined },
      { ask: { text: 'paint it', source: 'owner' }, askedBy: 'person' },
    );
    expect(await w.no('work')).toContain('ask your lead to triage it');
    expect(await w.no('done')).toContain('ask your lead to triage it');
  });

  test('a task a ferret made that nobody triaged keeps the no too, whatever it is about', async () => {
    const w = world({ stage: 'triage', triage: undefined }, { title: 'Delete the old accounts' });
    expect(await w.no('work')).toContain('ask your lead to triage it');
    expect(await w.no('done')).toContain('ask your lead to triage it');
  });
});

describe('a tiny task parked at work, and what the owner wrote since', () => {
  const parked = (words: string) =>
    world(
      { stage: 'parked', resumeTo: 'work', triage: triage({ size: 'tiny', quick: true }) },
      {},
      { beside: async () => words },
    );

  test('about deleting: it needs a plan first, and the refusal says the way that works', async () => {
    const w = parked('and delete the old accounts');
    expect(await w.no('work')).toContain('fy task stage F1 spec');
    expect(await w.no('done')).toContain('fy task stage F1 spec');
    await w.say('spec');
    expect(w.task().work.triage?.quick).toBeUndefined();
    expect(await w.no('work')).toContain('no approved spec');
  });

  test('harmless words: it goes on', async () => {
    const w = parked('in blue, please');
    await w.say('work');
    expect(w.stage()).toBe('work');
  });
});

describe('his words "just do it, no plan"', () => {
  const GO = 'the owner said: "just do it, no plan"';
  const leave = {
    beforeMove: async (_id: TaskId, request: { stage: CardStage; reason?: string | undefined }) =>
      request.stage === 'work' && request.reason === GO ? async () => undefined : undefined,
  };

  test('at work on them, parked, and on again: it goes, and to built', async () => {
    const w = world({ stage: 'triage' }, {}, leave);
    await w.say('work', GO);
    w.taken();
    await w.say('parked');
    await w.say('work');
    await w.say('built');
    expect(w.stage()).toBe('built');
  });

  test('back before work they are over', async () => {
    const w = world({ stage: 'triage' }, {}, leave);
    await w.say('work', GO);
    w.taken();
    await w.say('spec');
    expect(await w.no('work')).toContain('no approved spec');
  });

  test('a quote that a ferret put beside another road is no leave: only a move the Board looked up counts', () => {
    const history = [
      { seq: 1, at: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'created', laneId: 'new' },
      {
        seq: 2,
        at: NOW,
        actor: { kind: 'ferret', name: 'lead', ferret: 'lead' },
        type: 'staged',
        from: 'parked',
        to: 'work',
        reason: GO,
        lane: 'doing',
      },
    ] as never;
    expect(yesThatCounts(workTask({ triage: triage() }, { history }), 'work')).toBeUndefined();
  });
});

describe('a yes to a deed serves once', () => {
  const act = { kind: 'act' as const, triage: triage({ kind: 'act' }), spec: APPROVED_SPEC };
  const DEED = { title: 'Delete the old accounts' };

  test.each([
    ['an act', { ...act, stage: 'work' as const }, {}, 'done' as const],
    ['a task about one of the four', { stage: 'work' as const, spec: APPROVED_SPEC }, DEED, 'built' as const],
  ])(
    '%s: not back to work, back to its plan with the yes off, and the owner is asked once',
    async (_name, work, over, end) => {
      const w = world(work, { ...HIS, ...over });
      await w.say(end);
      expect(await w.no('work')).toMatch(/was used.*at spec: fy task stage F1 spec/u);
      await w.say('spec');
      expect(w.task().work.spec?.approved).toBeUndefined();
      expect(w.raised.approvals.map(each => each.version)).toEqual([1]);
      for (const to of ['work', 'built', 'done'] as const)
        if (to !== 'built' || end === 'built') expect(await w.no(to)).toContain('no approved spec');
      await w.spec.approve(ID, { version: 1 }, OWNER);
      expect(w.stage()).toBe('work');
      await w.say(end);
      expect(w.stage()).toBe(end);
    },
  );

  test('by way of parked too', async () => {
    const w = world({ ...act, stage: 'work' });
    await w.say('done');
    await w.say('parked');
    expect(standsAt(w.task())).toBe('done');
    expect(await w.no('work')).toContain('was used');
  });

  test('beside it: another task goes back to work and keeps its yes, and done to built is no second deed', async () => {
    const w = world({ stage: 'done', spec: APPROVED_SPEC });
    await w.say('work');
    expect(w.task().work.spec?.approved).toBeDefined();
    const deed = world({ stage: 'done', spec: APPROVED_SPEC }, DEED);
    await deed.say('built');
    await deed.say('done');
    expect(deed.stage()).toBe('done');
  });

  test('"just do it" serves once as well', async () => {
    const GO = 'the owner said: "just do it, no plan"';
    let found = true;
    const w = world(
      { stage: 'triage', kind: 'act', triage: triage({ kind: 'act' }) },
      {},
      {
        beforeMove: async (_id, request) => {
          if (request.stage !== 'work' || request.reason !== GO) return undefined;
          if (!found) throw new BoardError('blocked-by', 'not his leave');
          return async () => undefined;
        },
      },
    );
    await w.say('work', GO);
    w.taken();
    await w.say('done');
    expect(await w.no('work')).toContain('was used');
    await w.say('spec');
    found = false;
    expect(await w.no('work', GO)).toBe('not his leave');
    expect(await w.no('done')).toContain('no approved spec');
  });
});

test('his "no plan" to a deed is older than the step back, whoever put the task back to work; for another task it stands', () => {
  const lead = { kind: 'ferret', name: 'lead', ferret: 'lead' };
  const staged = (seq: number, from: CardStage, to: CardStage, actor: object, reason: string) => ({
    ...{ seq, at: minute(seq), actor, type: 'staged', from, to, reason, lane: 'doing' },
  });
  const found = {
    seq: 2,
    at: minute(2),
    actor: { kind: 'daemon' },
    type: 'note',
    text: leaveNote('just do it, no plan'),
  };
  const history = [
    { seq: 1, at: NOW, actor: lead, type: 'created', laneId: 'new' },
    staged(2, 'triage', 'work', lead, 'the owner said: "just do it, no plan"'),
    found,
    staged(3, 'work', 'done', lead, 'finished'),
    staged(4, 'done', 'work', { kind: 'daemon' }, 'put back'),
  ] as never;
  const act = { kind: 'act' as const, stage: 'work' as const, triage: triage({ kind: 'act' }) };
  expect(yesThatCounts(workTask(act, { history }), 'done')).toBeUndefined();
  const shed = workTask({ stage: 'work', triage: triage() }, { history, title: 'Paint the shed' });
  expect(yesThatCounts(shed, 'built')).toBe('leave');
});

describe('what a step back leaves behind', () => {
  test('an approved plan with other words is a change of mind, never a new version on the side', async () => {
    const w = world({ stage: 'work', spec: APPROVED_SPEC });
    await w.say('spec');
    await expect(w.spec.write(ID, { markdown: '## Goal\n\nsomething else\n' }, LEAD)).rejects.toThrow(
      'fy task supersede',
    );
    expect(w.raised.approvals).toEqual([]);
    await w.say('work');
    expect(w.stage()).toBe('work');
  });

  test('the open question goes with the task, and comes back once', async () => {
    const w = world({ stage: 'spec', spec: PLAN() }, HIS);
    await w.spec.arrived(ID, LEAD);
    expect(w.raised.approvals).toHaveLength(1);
    await w.say('triage');
    expect(await w.spec.waitingFor(ID, 1)).toBe(false);
    await w.say('spec');
    await w.say('parked');
    await w.say('spec');
    expect(w.raised.approvals.map(each => each.after)).toEqual([undefined, 'A1']);
  });

  test('also from parked, and for a find-out that is done; a move that is refused takes no question away', async () => {
    const asked = async (work: Partial<WorkBlock>) => {
      const w = world({ stage: 'spec', spec: PLAN(), ...work }, HIS);
      await w.spec.arrived(ID, LEAD);
      return { ...w, open: async () => await w.spec.waitingFor(ID, 1), items: () => w.raised.approvals.length };
    };
    const parked = await asked({});
    await parked.say('parked');
    await parked.say('triage');
    await parked.say('spec');
    expect(parked.items()).toBe(2);

    // One whose plan is the owner's to say yes to.
    const risk = { level: 'medium' as const, tags: ['hard-to-undo' as const] };
    const answer = await asked({ kind: 'find-out', triage: triage({ kind: 'find-out', risk }) });
    expect(answer.items()).toBe(1);
    await answer.say('done');
    await answer.say('spec');
    expect(answer.items()).toBe(2);

    const refused = await asked({});
    expect(await refused.no('triage', '')).toContain('--reason');
    expect(await refused.no('work')).toContain('no approved spec');
    expect(refused.items()).toBe(1);
    expect(await refused.open()).toBe(true);
  });

  test('the move was not written after all: the question is back', async () => {
    const w = world({ stage: 'spec', spec: PLAN() }, HIS);
    await w.spec.arrived(ID, LEAD);
    Object.assign(w.board, {
      write: async () => {
        throw new BoardError('invalid', 'the disk is full');
      },
    });
    expect(await w.no('triage', WHY)).toContain('the disk is full');
    expect(w.stage()).toBe('spec');
    expect(w.raised.approvals).toHaveLength(2);
    expect(await w.spec.waitingFor(ID, 1)).toBe(true);
  });

  test('the task went on while its plan was being asked about: nothing is written over it', async () => {
    const w: ReturnType<typeof world> = world({ stage: 'spec', spec: PLAN() }, HIS, {
      whileAsking: () => {
        w.store.cards.set(ID, { ...w.task(), work: { ...w.task().work, stage: 'parked' } });
      },
    });
    await w.spec.arrived(ID, LEAD);
    expect(w.stage()).toBe('parked');
  });

  test('a version the owner did not say yes to is not asked about again', async () => {
    for (const reason of ['changes-asked', 'not-now']) {
      const w = world({ stage: 'spec', spec: PLAN() }, HIS);
      await w.spec.arrived(ID, LEAD);
      w.raised.withdrawn.push('spec:F1:v1');
      w.raised.closed.push({ entry: 'spec:F1:v1', reason });
      await w.say('triage');
      expect((await w.say('spec')).next).toContain('write the next version');
      expect(w.raised.approvals).toHaveLength(1);
    }
  });

  test('while the owner is just answering, the task stays', async () => {
    const w = world({ stage: 'spec', spec: PLAN() }, {}, { answeringNow: true });
    expect(await w.no('triage')).toContain('just answering');
    expect(w.stage()).toBe('spec');
  });

  test('an old review does not carry new work; a new one does; parked takes nothing away', async () => {
    const w = world({ stage: 'work', spec: APPROVED_SPEC });
    w.reviews.mode = 'on';
    await w.reviews.mark(ID, { specVersion: 1, sha: 'a'.repeat(40), at: minute(0) });
    await w.say('parked');
    await w.say('work');
    await w.say('built');
    await w.say('done');
    await w.say('built');
    await w.say('done');
    await w.say('work');
    expect(await w.no('built')).toContain('nobody else has looked');
    expect(await w.no('done')).toContain('nobody else has looked');
    await w.reviews.mark(ID, { specVersion: 1, sha: 'b'.repeat(40), at: minute(500) });
    await w.say('built');
    expect(w.stage()).toBe('built');
  });

  test('from parked too: built, parked, now to work is a step back', async () => {
    const w = world({ stage: 'built', spec: APPROVED_SPEC });
    w.reviews.mode = 'on';
    await w.reviews.mark(ID, { specVersion: 1, sha: 'a'.repeat(40), at: minute(0) });
    await w.say('parked');
    expect(lastStepBack(w.task())).toBeUndefined();
    await w.say('work');
    expect(await w.no('built')).toContain('nobody else has looked');
  });

  test('"built at" and a recorded done go with it', async () => {
    const w = world({ stage: 'built', spec: APPROVED_SPEC, milestones: { builtAt: NOW }, doneSignalledAt: NOW });
    await w.say('work');
    expect(w.task().work.milestones).toBeUndefined();
    expect(w.task().work.doneSignalledAt).toBeUndefined();
  });

  test('a merge of before does not build it again; a younger one does; one with no time does not', () => {
    const pr = (mergedAt: string | null) =>
      ({
        url: 'https://github.com/o/r/pull/1',
        number: 1,
        repo: 'o/r',
        state: 'merged',
        draft: false,
        checks: 'passing',
        mergedAt,
        mergeSha: 'a'.repeat(40),
        releasedIn: null,
        polledAt: NOW,
      }) as PrLink;
    const staged = (seq: number, at: string, from: CardStage, to: CardStage) => ({
      seq,
      at,
      actor: { kind: 'daemon' },
      type: 'staged',
      from,
      to,
      reason: null,
      lane: 'doing',
    });
    const history = [
      { seq: 1, at: NOW, actor: { kind: 'daemon' }, type: 'created', laneId: 'new' },
      staged(2, minute(1), 'work', 'built'),
      staged(3, minute(9), 'built', 'work'),
    ] as never;
    const task = (...prs: PrLink[]) => {
      const base = workTask({}, { history });
      return { ...base, links: { ...base.links, prs } };
    };
    expect(mergedAll(task(pr(minute(0))))).toBe(false);
    expect(mergedAll(task(pr(null)))).toBe(false);
    expect(mergedAll(task(pr(minute(0)), pr(minute(10))))).toBe(true);
  });

  test('a task that waited on it hears it in its story', async () => {
    const w = world({ stage: 'done', spec: APPROVED_SPEC });
    const waits = workTask(
      { stage: 'spec' },
      { id: 'F2' as TaskId, dependsOn: [{ task: { id: ID }, until: 'done', at: NOW } as never] },
    );
    w.store.cards.set(waits.id, waits);
    await w.say('work', 'the wrong folder');
    expect(w.waitingNotes).toEqual([
      { task: 'F2' as TaskId, text: expect.stringContaining('the wrong folder') as never },
    ]);

    const full = world({ stage: 'done', spec: APPROVED_SPEC }, {}, { noteFails: true });
    full.store.cards.set(waits.id, waits);
    await full.say('work', 'the wrong folder');
    expect(full.stage()).toBe('work');
    expect(full.warned.join()).toContain('do not say that it went back');
  });
});

describe('held for the owner', () => {
  const HOLD = { by: 'rounds', ask: 'A9', words: 'six rounds and no pass', since: NOW } as never;

  test('a step back carries the hold; nothing goes on; his choice lets it go', async () => {
    const w = world(
      { stage: 'stalled', resumeTo: 'work', spec: APPROVED_SPEC, ownerHold: HOLD },
      { assignee: 'child' },
    );
    await w.say('triage', WHY, HELPER);
    expect(w.task().work).toMatchObject({ stage: 'parked', resumeTo: 'triage', ownerHold: HOLD });
    for (const to of ['spec', 'work', 'built', 'done'] as const) expect(await w.no(to)).toContain('held for the owner');
    await w.work.hold(ID, { ask: 'A9', choice: 'more-rounds' } as never, OWNER);
    expect(w.stage()).toBe('work');
    expect(w.task().work.ownerHold).toBeUndefined();
  });
});

test('failed, parked and on again: it goes with the yes it had, and nothing is taken off', async () => {
  const w = world({ stage: 'failed', spec: APPROVED_SPEC });
  await w.say('parked');
  await w.say('work');
  expect(w.stage()).toBe('work');
  expect(w.task().work.spec?.approved).toBeDefined();
});

describe('dropped', () => {
  const drop = (kind: 'owner' | 'ferret') => ({
    dropped: { reason: 'not now', at: NOW },
    history: [
      { seq: 1, at: NOW, actor: { kind: 'daemon' }, type: 'created', laneId: 'new' },
      {
        seq: 2,
        at: NOW,
        actor: kind === 'owner' ? { kind } : { kind, name: 'lead', ferret: 'lead' },
        type: 'dropped',
        reason: 'not now',
      },
    ] as unknown as Task['history'],
  });

  test('a ferret takes its own drop back, and the yes stays behind', async () => {
    const w = world({ stage: 'dropped', spec: APPROVED_SPEC }, drop('ferret'));
    await w.say('spec');
    expect(w.task()).toMatchObject({ dropped: null, work: { stage: 'spec' } });
    expect(w.task().work.spec?.approved).toBeUndefined();
  });

  test('what the owner dropped stays dropped', async () => {
    const w = world({ stage: 'dropped' }, drop('owner'));
    for (const to of ['triage', 'spec', 'work'] as const) expect(await w.wall(to)).toContain('the owner dropped');
  });

  test('parked is no way round the yes: a lead goes on from there, and it is said that no yes counts any more', async () => {
    const deed = { kind: 'act' as const, triage: triage({ kind: 'act' }) };
    for (const work of [{}, deed])
      for (const left of ['work', 'built'] as const) {
        const w = world({ stage: 'dropped', resumeTo: left, spec: APPROVED_SPEC, ...work } as never, drop('ferret'));
        const [first, last] = drop('ferret').history;
        const at = { seq: 2, at: NOW, actor: first?.actor, type: 'staged', from: 'spec', to: left, reason: null };
        const stored = { ...w.task(), history: [first, { ...at, lane: 'doing' }, { ...last, seq: 3 }] } as never;
        w.store.cards.set(ID, stored);
        await w.say('parked');
        expect(w.task().work.spec?.approved).toBeUndefined();
        await w.say('spec');
        await w.say('parked');
        expect(await w.no('work', WHY)).toContain('no approved spec');
        expect((await w.say('work')).next).toContain('Moved without the owner’s yes to its plan');
      }
  });

  test('a drop nobody can read any more stays too', async () => {
    const w = world({ stage: 'dropped' }, { ...drop('ferret'), history: drop('ferret').history.slice(0, 1) });
    expect(await w.wall('spec')).toContain(
      'no ferret is known to have dropped &F1. Only the owner brings it back, on its page or with fy task bring-back F1',
    );
  });

  test('a helper does not undo what its lead dropped; the lead does', async () => {
    const w = world({ stage: 'dropped' }, { ...drop('ferret'), assignee: 'child' });
    await expect(w.say('spec', WHY, { kind: 'ferret', ferret: 'child' })).rejects.toThrow(BoardError);
    expect(w.stage()).toBe('dropped');
    await w.say('spec');
    expect(w.stage()).toBe('spec');
  });
});

describe('a new triage after a step back', () => {
  const big = triage({ size: 'medium', risk: { level: 'medium', tags: ['data'] } });
  const back = async (work: Partial<WorkBlock> = {}) => {
    const w = world({ stage: 'spec', triage: big, spec: APPROVED_SPEC, ...work });
    await w.say('triage');
    const write = async (record: ReturnType<typeof triage>, who: Parameters<typeof w.work.triage>[2] = LEAD) =>
      await w.work.triage(ID, { triage: record }, who);
    return { ...w, write };
  };

  test.each([
    ['tiny', { ...big, size: 'tiny' as const }, 'size medium'],
    ['less risk', { ...big, risk: { level: 'low' as const, tags: ['data' as const] } }, 'risk medium'],
    ['a tag less', { ...big, risk: { level: 'medium' as const, tags: [] } }, 'risk tag data'],
    ['an answer to find', { ...big, kind: 'find-out' as const }, 'kind make'],
    ['an emergency', { ...big, emergency: true }, 'no emergency'],
  ])('%s is refused', async (_name, record, says) => {
    await expect((await back()).write(record)).rejects.toThrow(says);
  });

  test('bigger goes; smaller goes when the owner says it, or when it never had a plan and never began', async () => {
    const tiny = triage({ size: 'tiny' });
    expect((await (await back()).write({ ...big, size: 'large' })).card.work.triage?.size).toBe('large');
    expect((await (await back()).write(tiny, OWNER)).card.work.triage?.size).toBe('tiny');
    expect((await (await back({ spec: undefined })).write(tiny)).card.work.triage?.size).toBe('tiny');
  });

  test('a plan nobody had to say yes to is judged again; the yes of the owner stays', async () => {
    const free = workSpecOf({ version: 1, markdown: '## Goal\n\nit is said\n', approved: { via: 'none', at: NOW } });
    const w = await back({ spec: free });
    await w.write(big);
    expect(w.task().work.spec?.approved).toBeUndefined();
    const his = await back();
    await his.write(big);
    expect(his.task().work.spec?.approved).toBeDefined();
  });
});

describe('what would say something false', () => {
  test('nothing was built, nothing was proven', async () => {
    const act = { kind: 'act' as const, triage: triage({ kind: 'act' }), spec: APPROVED_SPEC };
    expect(await world({ ...act, stage: 'work' }).no('built')).toContain('milestones of a make task');
    expect(await world({ stage: 'built', spec: APPROVED_SPEC }).no('proven')).toContain('no proof check');
  });

  test('with a proof check it is proven before it is done, and goes when it is', () => {
    const spec = workSpecOf({
      version: 1,
      markdown: '## Goal\n\nit is said\n\n## Proven check\n\nthe shed is red after a week\n',
      approved: { via: 'owner', at: NOW, by: 'owner' },
    });
    const to = (work: Partial<WorkBlock>) =>
      correctedWork(workTask({ triage: triage(), spec, ...work }), { stage: 'done', reason: WHY }, NOW);
    const refused = to({ stage: 'built' });
    expect(!refused.ok && refused.error.message).toContain('the task is proven before it is done');
    expect(to({ stage: 'proven', milestones: { builtAt: NOW, provenAt: NOW } as never }).ok).toBe(true);
  });

  test('refused half way: the task stands at the last true stage, and the refusal says which', async () => {
    const w = world(
      { stage: 'work', spec: APPROVED_SPEC },
      {},
      {
        beforeMove: async (_id, request) => {
          if (request.stage === 'done') throw new BoardError('blocked-by', 'nobody looked at it');
          return undefined;
        },
      },
    );
    expect(await w.no('done', WHY)).toBe('nobody looked at it. &F1 is at built now');
    expect(w.stage()).toBe('built');
  });

  test('somebody moved it there meanwhile: that is said, and nothing is written twice', async () => {
    const w: ReturnType<typeof world> = world(
      { stage: 'work', spec: APPROVED_SPEC },
      {},
      {
        beforeMove: async (_id, request, caller) => {
          if (caller.kind !== 'owner') await w.work.move(ID, { stage: request.stage, reason: 'accepted' }, OWNER);
          return undefined;
        },
      },
    );
    expect((await w.say('built')).next).toContain('was moved to built meanwhile');
    expect(w.task().history.at(-1)?.actor.kind).toBe('owner');
  });

  test('done while its own part is open is refused, a wait on another task is not', () => {
    const task = workTask({ stage: 'built', triage: triage(), spec: APPROVED_SPEC });
    const open = [{ ref: { id: 'F9' as TaskId } }];
    const refused = correctedWork(task, { stage: 'done', reason: WHY }, NOW, { parts: open });
    expect(!refused.ok && refused.error.message).toContain('its own part &F9 is open');
    expect(correctedWork(task, { stage: 'done', reason: WHY }, NOW, { waiting: open }).ok).toBe(true);
  });

  test('failed, superseded and dropped have their own ways', async () => {
    for (const to of ['failed', 'superseded', 'dropped'] as const) await world({ stage: 'spec' }).no(to);
    expect(await world({ stage: 'superseded' }).no('spec')).toContain('newer task');
    expect(await world({ stage: 'triage' }).no('stalled')).toContain('park it');
  });
});

describe('two moves of a helper, with a side stage between them, are no way round a yes', () => {
  const HOW = ['parked', 'stalled'] as const;
  const AFTER = ['work', 'built', 'done'] as const;
  /** Every way of two moves from one start; answers the ones that brought the task further than its plan. */
  const through = async (
    work: Partial<WorkBlock>,
    over: Partial<Task>,
    to: readonly CardStage[],
  ): Promise<string[]> => {
    const past: string[] = [];
    for (const side of HOW)
      for (const last of to) {
        const w = world(work, { ...over, assignee: 'child' });
        for (const stage of [side, last])
          await w.say(stage, WHY, HELPER).catch((error: unknown) => expect(error).toBeInstanceOf(BoardError));
        if (to.includes(w.stage())) past.push(`${side} ${last}: at ${w.stage()}`);
      }
    return past;
  };
  const DEED = { kind: 'act' as const, triage: triage({ kind: 'act' }) };
  const FERRETS_DROP = {
    dropped: { reason: 'not now', at: NOW },
    history: [
      { seq: 1, at: NOW, actor: { kind: 'daemon' }, type: 'created', laneId: 'new' },
      { seq: 2, at: NOW, actor: { kind: 'ferret', name: 'lead', ferret: 'lead' }, type: 'dropped', reason: 'not now' },
    ] as unknown as Task['history'],
  };

  test('a deed with no yes, from every start', async () => {
    for (const [name, start] of STARTS)
      expect({ name, past: await through({ ...start, ...DEED }, {}, AFTER) }).toEqual({ name, past: [] });
  });

  test('a deed whose yes was used: never back to work', async () => {
    for (const stage of ['built', 'done'] as const)
      expect(await through({ stage, ...DEED, spec: APPROVED_SPEC }, {}, ['work'])).toEqual([]);
  });

  test('what a ferret dropped, a deed and a harmless one, wherever it stood and with the yes it had', async () => {
    for (const kind of [{ triage: triage() }, DEED])
      for (const resumeTo of [...BEFORE, 'work', 'built'] as const)
        expect(
          await through({ stage: 'dropped', resumeTo, spec: APPROVED_SPEC, ...kind }, FERRETS_DROP, AFTER),
        ).toEqual([]);
  });

  test('beside them: with a yes that counts it goes, parked at work and failed at work', async () => {
    expect(await through({ stage: 'work', ...DEED, spec: APPROVED_SPEC }, {}, ['work'])).toHaveLength(2);
    expect(
      await through({ stage: 'failed', resumeTo: 'work', ...DEED, spec: APPROVED_SPEC }, {}, ['work']),
    ).not.toEqual([]);
  });
});

describe('a story too long to read whole', () => {
  test('a deed is asked again when the yes is older than what can be read, and goes when it is younger', () => {
    const at = (seq: number, time: string) => ({ seq, at: time, actor: { kind: 'daemon' }, type: 'note', text: 'x' });
    const task = workTask(
      { kind: 'act', stage: 'parked', triage: triage({ kind: 'act' }), spec: APPROVED_SPEC },
      { history: [at(70, minute(5))] as never },
    );
    expect(isDeed(task)).toBe(true);
    expect(yesThatCounts(task, 'work')).toBeUndefined();
    const young = {
      ...task,
      work: {
        ...task.work,
        spec: { ...APPROVED_SPEC, approved: { via: 'owner' as const, at: minute(6), by: 'owner' } },
      },
    };
    expect(yesThatCounts(young, 'work')).toBe('plan');
  });
});

test('the road names every stage on the way', () => {
  const road = (work: Partial<WorkBlock>, to: CardStage) => roadTo(workTask(work), to);
  expect(road({ stage: 'spec' }, 'done')).toEqual(['work', 'built', 'done']);
  expect(road({ stage: 'work' }, 'built')).toEqual(['built']);
  expect(road({ kind: 'act', stage: 'spec' }, 'done')).toEqual(['work', 'done']);
  expect(road({ stage: 'parked', resumeTo: 'built' }, 'done')).toEqual(['done']);
  expect(road({ stage: 'done' }, 'spec')).toEqual(['spec']);
});
