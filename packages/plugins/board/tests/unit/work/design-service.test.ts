import { describe, expect, test } from 'bun:test';
import type { Task, TaskId, TriageRecord, WorkBlock, WorkStageRequest } from '../../../contract/index.ts';
import {
  openNonCardBlocks,
  PICTURE_ALONE,
  requiredSections,
  triageDepth,
  workSpecOf,
} from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { designWorld, PNG, shaOf } from '../../support/design-world.ts';
import { HE_ASKS, TOPIC } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const STRANGER: BoardCaller = { kind: 'ferret', ferret: 'stranger' };
const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
const PAGES = {
  start: '# The garden\n\nHow it shall be.\n',
  rain: '# Rain\n\n## Decisions\n\n- keep the tank [owner]\n',
};
const OWN = { topics: { A7: { autonomy: 'own', pinned: [] } } } as const;

const LARGE: TriageRecord = triage({
  size: 'large',
  clarity: clarity({ approachKnown: false }),
  discovery: ['survey'],
});
/** A task in its Discovery, the owner's own ask unless `over` says otherwise. */
const inDiscovery = (over: Partial<Task> = {}, work: Partial<WorkBlock> = {}): Task =>
  boardTask({
    askedBy: 'person',
    work: {
      kind: 'make',
      stage: 'discovery',
      triage: LARGE,
      topic: TOPIC,
      discovery: { outcome: null, assumptions: [] },
      ...work,
    },
    ...over,
  });
const ofFerret = (work: Partial<WorkBlock> = {}): Task => inDiscovery({ askedBy: 'agent' }, work);
const findOut = (over: Partial<Task> = {}): Task =>
  inDiscovery(over, {
    kind: 'find-out',
    stage: 'work',
    triage: triage({ kind: 'find-out', size: 'large' }),
    spec: workSpecOf({ version: 1, markdown: '## Goal\n\nx\n', approved: { via: 'none', at: NOW } }),
  });

const refusal = async (work: Promise<unknown>): Promise<BoardError> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};
const spec = (record: TriageRecord): string =>
  [
    '# Spec',
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- keep it [rule]' : 'something said',
      '',
    ]),
    '## Fits with the open work',
    '- nothing fits: the other tasks here are about other things',
    '',
  ].join('\n');
const CLEAR = (): NonNullable<WorkStageRequest['discovery']> => ({
  settle: [],
  add: [],
  outcome: { outcome: 'clear' },
});

describe('a task without a design', () => {
  test('a large one goes from Discovery to its spec as today, and nobody is asked about a design', async () => {
    const world = designWorld([inDiscovery()]);
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    expect(world.task(F1).work.stage).toBe('spec');
    expect(world.items).toEqual([]);
    expect(await world.service.view(F1, OWNER)).toBeNull();
    const asked = await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(asked.approval.reasons.map(reason => reason.code)).not.toContain('design-unsettled');
  });
  test('a ferret’s own on a topic that runs by itself: its spec runs on as today', async () => {
    const world = designWorld([ofFerret()], OWN);
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    const taken = await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(taken.approval).toMatchObject({ state: 'approved', approver: 'none' });
  });
});

test('designs that cannot be read stop no task that never had one', async () => {
  const world = designWorld([ofFerret()], OWN);
  world.designs.broken = true;
  await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
  expect((await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD)).approval.approver).toBe('none');
  expect(world.warned.join()).toContain('cannot be read');
});

describe('handing a design over', () => {
  test('the owner is asked once, about this version, and the task stays in its Discovery', async () => {
    const world = designWorld([inDiscovery()]);
    const { design, next } = await world.hand(F1, PAGES, LEAD);
    expect(design).toMatchObject({
      version: 1,
      state: 'waits',
      approver: 'owner',
      canApprove: false,
      inForce: null,
      agenda: 'A1',
    });
    expect(design.pages.map(page => page.id)).toEqual(['start', 'rain']);
    expect(next).toBe('Version 1 waits for the owner’s yes. Raise no second question about it.');
    expect(world.items).toHaveLength(1);
    expect(world.items[0]).toMatchObject({ version: 1, topic: TOPIC });
    expect(world.task(F1).work.stage).toBe('discovery');
    expect(world.task(F1).worldBlocks).toMatchObject([{ kind: 'decision', freedBy: 'design-approval' }]);
    expect((await world.view(F1, OWNER)).canApprove).toBe(true);
  });
  test('a draft asks nobody, blocks nothing and cannot be approved', async () => {
    const world = designWorld([inDiscovery()]);
    const { design } = await world.hand(F1, PAGES, LEAD, { draft: true });
    expect(design).toMatchObject({ state: 'draft', approver: null });
    expect(world.items).toEqual([]);
    expect(world.task(F1).worldBlocks).toBeUndefined();
    expect((await refusal(world.service.approve(F1, { version: 1 }, OWNER))).code).toBe('version-conflict');
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    expect(world.task(F1).work.stage).toBe('spec');
  });
  test('the same request again is the same version, with no second line in the story', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD, { requestId: 'r1' });
    const lines = world.task(F1).history.length;
    expect((await world.hand(F1, PAGES, LEAD, { requestId: 'r1' })).design.version).toBe(1);
    expect(world.task(F1).history).toHaveLength(lines);
    expect(world.items).toHaveLength(1);
  });
  test('the next version takes the place of the one that waits, and its item is closed', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.hand(F1, { ...PAGES, beds: '# Beds\n' }, LEAD);
    expect(world.closed).toEqual([{ version: 1, reason: 'superseded' }]);
    expect((await world.view(F1, OWNER)).version).toBe(2);
    expect((await world.view(F1, OWNER, 1)).state).toBe('older');
    expect((await refusal(world.service.approve(F1, { version: 1 }, OWNER))).code).toBe('version-conflict');
    expect(world.task(F1).work.stage).toBe('discovery');
  });
  test('not at another stage, not before a triage, not for a dropped task: the sentence says how to get there', async () => {
    const at = async (task: Task) =>
      (
        await refusal(
          designWorld([task]).service.hand(
            F1,
            { content: { pages: [{ id: 'a', title: 'A', sha: shaOf('a'), bytes: 1 }], pictures: [] } },
            LEAD,
          ),
        )
      ).message;
    expect(await at(inDiscovery({}, { stage: 'spec' }))).toContain('fy task stage F1 discovery --reason');
    expect(await at(inDiscovery({}, { triage: undefined }))).toContain('fy task triage F1');
    expect(await at(inDiscovery({ dropped: { reason: 'no', at: NOW } }))).toContain('is over');
    expect(await at({ ...findOut(), work: { ...findOut().work, stage: 'spec' } })).toContain(
      'fy task stage F1 work --reason',
    );
  });
  test('an open blocking question: the owner is not asked yet, a draft is fine', async () => {
    const world = designWorld([
      inDiscovery(
        {},
        { discovery: { outcome: null, assumptions: [{ text: 'is there water', blocking: true, status: 'open' }] } },
      ),
    ]);
    const refused = await refusal(world.hand(F1, PAGES, LEAD));
    expect(refused.message).toContain('is there water');
    expect(refused.message).toContain('--draft');
    expect((await world.hand(F1, PAGES, LEAD, { draft: true })).design.state).toBe('draft');
  });
  test('a ferret that has no part in the task sends nothing', async () => {
    const world = designWorld([inDiscovery()]);
    expect((await refusal(world.send(F1, PAGES, STRANGER))).code).toBe('forbidden');
    expect((await refusal(world.service.missing(F1, [shaOf('a')], STRANGER))).code).toBe('forbidden');
  });
  test('a task marked tiny is not tiny any more', async () => {
    const world = designWorld(
      [findOut({ askedBy: 'person' })].map(task => ({
        ...task,
        work: { ...task.work, triage: { ...task.work.triage, quick: true } as never },
      })),
    );
    await world.hand(F1, PAGES, LEAD);
    expect(world.task(F1).work.triage?.quick).toBeUndefined();
  });
  test('an item that cannot be raised does not take the design with it', async () => {
    const world = designWorld([inDiscovery()]);
    world.fail.raise = new Error('Asks is away');
    const { design, next } = await world.hand(F1, PAGES, LEAD);
    expect(design.state).toBe('waits');
    expect(next).toContain('Asks is away');
    expect(world.task(F1).history.at(-1)).toMatchObject({ type: 'note' });
    expect((await world.service.approve(F1, { version: 1 }, OWNER)).design.state).toBe('approved');
  });
});

test('an item that could not be closed holds no yes back', async () => {
  const world = designWorld([inDiscovery()]);
  await world.hand(F1, PAGES, LEAD);
  world.fail.close = new Error('Asks is away');
  expect((await world.service.approve(F1, { version: 1 }, OWNER)).design.state).toBe('approved');
  expect(world.warned.join()).toContain('was not closed: Asks is away');
});

describe('the topic the question stands on', () => {
  const without = (): Task => {
    const { topic: _topic, ...work } = inDiscovery().work;
    return { ...inDiscovery(), work };
  };
  test('a task with none is asked about on none', async () => {
    const world = designWorld([without()]);
    expect((await world.hand(F1, PAGES, LEAD)).design.state).toBe('waits');
    expect(world.items.map(item => item.topic)).toEqual([undefined]);
    expect(world.task(F1).work.topic).toBeUndefined();
  });
});

describe('what its ferret is told to do next', () => {
  test('a find-out that needs no yes has its result', async () => {
    const world = designWorld([findOut({ askedBy: 'agent' })], OWN);
    expect((await world.hand(F1, PAGES, LEAD)).next).toContain('it is the result');
  });
  test('a later version that needs no yes: look at the spec', async () => {
    const world = designWorld([ofFerret()], OWN);
    await world.hand(F1, PAGES, LEAD);
    await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(world.task(F1).work.stage).toBe('work');
    expect((await world.hand(F1, { start: PAGES.start }, LEAD)).next).toContain('counts now and needs no yes');
  });
  test('a hand-over sent again after a newer one', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD, { requestId: 'r1' });
    await world.hand(F1, { start: PAGES.start }, LEAD);
    expect((await world.hand(F1, PAGES, LEAD, { requestId: 'r1' })).next).toContain('is not the one that counts');
  });
});

describe('who is asked', () => {
  test('a topic where the owner said "Ask me first", and one of the four, each with its own reason', async () => {
    const reasonOf = async (task: Task): Promise<string | undefined> => {
      const world = designWorld([task]);
      return (await world.hand(F1, PAGES, LEAD)).design.reasons[0]?.text;
    };
    expect(await reasonOf(ofFerret())).toContain('the owner said "Ask me first"');
    expect(await reasonOf({ ...ofFerret(), title: 'Delete the old records' })).toContain(
      'it is about deleting something',
    );
  });
  test('a ferret’s own design on a topic that runs by itself needs no yes: the task goes on to its spec', async () => {
    const world = designWorld([ofFerret()], OWN);
    const { design, next } = await world.hand(F1, PAGES, LEAD);
    expect(design).toMatchObject({ state: 'approved', approver: 'none', inForce: 1 });
    expect(next).toContain('fy task spec F1');
    expect(world.items).toEqual([]);
    expect(world.task(F1).work.stage).toBe('spec');
  });
  test('a new decision on ANY page needs a yes, and the lead decides whose', async () => {
    const world = designWorld([ofFerret()], OWN);
    const { design } = await world.hand(
      F1,
      { ...PAGES, tank: '# Tank\n\n## Decisions\n\n- a second tank [new]\n' },
      LEAD,
    );
    expect(design).toMatchObject({ state: 'waits', approver: null });
    expect(design.reasons.map(reason => reason.code)).toEqual(['new-decision']);
    expect(world.items[0]?.body.decisions).toEqual([{ page: 'tank', words: 'a second tank' }]);
  });
  test('a pinned suggestion named on a later page', async () => {
    const world = designWorld([ofFerret()], {
      topics: { A7: { autonomy: 'own', pinned: [{ id: 'p1', text: 'a rain clock' }] } },
    });
    expect(
      (await world.hand(F1, { start: '# A\n', clock: '# B\n\nWe build a rain clock.\n' }, LEAD)).design.reasons[0]
        ?.code,
    ).toBe('mix-idea');
  });
  test('a find-out inside its bound is asked about its design all the same', async () => {
    const world = designWorld([findOut()]);
    expect((await world.hand(F1, PAGES, LEAD)).design.approver).toBe('owner');
  });
});

describe('the owner approves', () => {
  test('the task goes to its spec, its item closes and its ferret is told', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    const { design } = await world.service.approve(F1, { version: 1 }, OWNER);
    expect(design).toMatchObject({ state: 'approved', inForce: 1, canApprove: false });
    expect(world.task(F1).work).toMatchObject({ stage: 'spec', discovery: { outcome: { outcome: 'clear' } } });
    expect(world.task(F1).worldBlocks?.every(block => block.freedAt !== undefined)).toBe(true);
    expect(world.closed).toEqual([{ version: 1, reason: 'approved' }]);
    expect(world.told).toMatchObject([{ verb: 'approve', version: 1 }]);
  });
  test('what they wrote with the yes stands on the task once, and its ferret hears it with the yes', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    const said = { version: 1, note: 'Make sure it is embedded.' };
    await world.service.approve(F1, said, OWNER, 'a1');
    await world.service.approve(F1, said, OWNER, 'a1');
    expect(world.task(F1).clarifications).toMatchObject([
      { text: 'Make sure it is embedded.', source: 'written with the yes to design version 1', by: { kind: 'owner' } },
    ]);
    expect(world.told[0]).toMatchObject({ verb: 'approve', note: 'Make sure it is embedded.' });
  });
  test('only the owner, whoever leads the task', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    expect((await refusal(world.service.approve(F1, { version: 1 }, LEAD))).code).toBe('forbidden');
    expect((await world.view(F1, LEAD)).canApprove).toBe(false);
  });
  test('a page changed between the question and the press: nothing moves', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.hand(F1, { ...PAGES, rain: '# Rain\n\nAnother one.\n' }, LEAD);
    expect((await refusal(world.service.approve(F1, { version: 1 }, OWNER))).code).toBe('version-conflict');
    expect(await world.service.waitingFor(F1, 1)).toBe(false);
    expect((await world.view(F1, OWNER)).inForce).toBeNull();
  });
  test('stopped between the yes and the move: the same answer again brings the task after it', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.fail.move = new Error('the daemon stopped');
    await expect(world.service.approve(F1, { version: 1 }, OWNER, 'a1')).rejects.toThrow('the daemon stopped');
    expect((await world.view(F1, OWNER)).state).toBe('approved');
    expect(world.task(F1).work.stage).toBe('discovery');
    delete world.fail.move;
    const lines = world.task(F1).history.filter(event => event.type === 'note').length;
    await world.service.approve(F1, { version: 1 }, OWNER, 'a1');
    expect(world.task(F1).work.stage).toBe('spec');
    expect(world.task(F1).history.filter(event => event.type === 'note')).toHaveLength(lines);
    expect(world.told).toHaveLength(1);
  });
  test('a blocking question opened in between: the yes stays, the task waits, then goes on by its ferret', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.work.move(
      F1,
      { stage: 'discovery', discovery: { settle: [], add: [{ text: 'does it freeze', blocking: true }] } },
      LEAD,
    );
    const { design, next } = await world.service.approve(F1, { version: 1 }, OWNER);
    expect(design.state).toBe('approved');
    expect(next).toContain('The yes stands');
    expect(world.task(F1).work.stage).toBe('discovery');
    expect(world.told[0]?.holds).toBeDefined();
    await world.work.move(F1, { stage: 'spec', discovery: { ...CLEAR(), settle: ['does it freeze'] } }, LEAD);
    expect(world.task(F1).work.stage).toBe('spec');
  });
  test('a line that could not be sent is tried again with the same answer', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.fail.told = new Error('later');
    await expect(world.service.approve(F1, { version: 1 }, OWNER, 'a1')).rejects.toThrow('later');
    delete world.fail.told;
    await world.service.approve(F1, { version: 1 }, OWNER, 'a1');
    expect(world.told).toHaveLength(1);
  });
  test('a find-out is done: the design is its result', async () => {
    const world = designWorld([findOut()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.approve(F1, { version: 1 }, OWNER);
    expect(world.task(F1).work.stage).toBe('done');
    expect((await world.view(F1, OWNER)).inForce).toBe(1);
  });
  test('a page that is not as it was handed over: no yes, and nothing moves', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.designs.parts.delete(`${F1} ${shaOf(PAGES.rain)}`);
    const refused = await refusal(world.service.approve(F1, { version: 1 }, OWNER));
    expect(refused.message).toContain('rain of design version 1 is not as it was handed over');
    expect((await world.view(F1, OWNER)).state).toBe('waits');
    expect(world.task(F1).work.stage).toBe('discovery');
  });
  test('a dropped task takes no yes', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.store.cards.set(F1, { ...world.task(F1), dropped: { reason: 'no', at: NOW } });
    expect((await refusal(world.service.approve(F1, { version: 1 }, OWNER))).message).toContain('was dropped');
    expect((await world.view(F1, OWNER)).canApprove).toBe(false);
  });
});

describe('the owner says "Change it"', () => {
  test('the task stays in its Discovery, its ferret gets the words, and goes past them only without the yes', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.change(F1, 1, 'less water', OWNER, 'a1');
    expect(await world.view(F1, OWNER)).toMatchObject({ state: 'changes', words: 'less water', canApprove: false });
    expect(world.told).toMatchObject([{ verb: 'change', words: 'less water' }]);
    expect(world.closed).toEqual([{ version: 1, reason: 'changes-asked' }]);
    expect(world.task(F1).work.stage).toBe('discovery');
    const moved = await world.work.move(F1, { stage: 'spec', reason: 'on with it', discovery: CLEAR() }, LEAD);
    expect(moved.next).toContain('Moved without a yes to its design');
    expect(await world.view(F1, OWNER)).toMatchObject({ state: 'changes', inForce: null });
  });
  test('the next version always comes back to the owner, also on a topic that runs by itself', async () => {
    const world = designWorld([ofFerret()], OWN);
    await world.hand(F1, { start: '# A\n\n## Decisions\n\n- two tanks [new]\n' }, LEAD);
    await world.service.change(F1, 1, 'one tank', OWNER, 'a1');
    const { design } = await world.hand(F1, { start: '# A\n' }, LEAD);
    expect(design).toMatchObject({ version: 2, state: 'waits', approver: 'owner' });
    expect(design.reasons[0]?.code).toBe('design-unsettled');
  });
  test('an older answer that comes again, when the next version waits: that one still waits, and the story says nothing twice', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.fail.told = new Error('later');
    await expect(world.service.change(F1, 1, 'less water', OWNER, 'a1')).rejects.toThrow('later');
    delete world.fail.told;
    await world.hand(F1, { ...PAGES, rain: '# Rain\n\nLess.\n' }, LEAD);
    const before = world.task(F1);
    await world.service.change(F1, 1, 'less water', OWNER, 'a1');
    expect(world.told.at(-1)).toMatchObject({ verb: 'change', version: 1 });
    expect(world.task(F1)).toEqual(before);
    expect(before.worldBlocks?.filter(block => block.freedAt === undefined)).toHaveLength(1);
  });
  test('the same answer again writes nothing twice', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.change(F1, 1, 'less', OWNER, 'a1');
    const lines = world.task(F1).history.length;
    await world.service.change(F1, 1, 'less', OWNER, 'a1');
    expect(world.task(F1).history).toHaveLength(lines);
  });
});

describe('a design that waits', () => {
  test('its lead goes past it, by a jump too, and that is no yes: the answer and the plan’s question say so', async () => {
    for (const stage of ['work', 'done'] as const) {
      const jumps = designWorld([inDiscovery()]);
      await jumps.hand(F1, PAGES, LEAD);
      const { next } = await jumps.work.move(F1, { stage, reason: 'on with it' }, LEAD);
      expect([stage, next]).toEqual([stage, expect.stringContaining('a yes to its design')]);
      expect(jumps.task(F1).work.stage).toBe(stage);
      expect(await jumps.view(F1, OWNER)).toMatchObject({ state: 'waits', inForce: null });
    }
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.work.move(F1, { stage: 'spec', reason: 'on with it', discovery: CLEAR() }, LEAD);
    expect(world.task(F1).work.stage).toBe('spec');
    await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(world.raised.approvals[0]?.design).toBe('You have not said yes to the design of this task.');
  });
  test('a find-out is done without it, and says so', async () => {
    const world = designWorld([findOut()]);
    await world.hand(F1, PAGES, LEAD);
    await world.work.move(F1, { stage: 'done', reason: 'answered' }, LEAD);
    expect(world.task(F1).work.stage).toBe('done');
    expect(JSON.stringify(world.task(F1).history)).toContain('without a yes to its design');
  });
  test('designs that cannot be read let its lead pass too, and never count as a yes', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.designs.broken = true;
    const { next } = await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    expect(next).toContain('a yes to its design');
  });
});

describe('a design that was taken back', () => {
  const taken = async (task: Task, sentBack: boolean, options: Parameters<typeof designWorld>[1] = {}) => {
    const world = designWorld([task], options);
    await world.hand(F1, { start: '# A\n\n## Decisions\n\n- two tanks [new]\n' }, LEAD);
    if (sentBack) await world.service.change(F1, 1, 'one tank', OWNER, 'a1');
    await world.service.withdraw(F1, { reason: 'it is smaller than I thought' }, LEAD);
    return world;
  };
  test.each([false, true])('its spec always asks the owner and says so (sent back before: %p)', async sentBack => {
    // The owner's by "Ask me first" on the topic; or its lead's to decide, until the owner sent it back.
    const world = await taken(ofFerret(), sentBack, sentBack ? OWN : {});
    expect(await world.view(F1, OWNER)).toMatchObject({ state: 'withdrawn', words: 'it is smaller than I thought' });
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    // Not one new decision in the spec, on a topic that runs by itself: without the design it would run on.
    const asked = await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(asked.approval).toMatchObject({ state: 'waiting-owner', approver: 'owner' });
    expect(asked.approval.reasons[0]?.code).toBe('design-unsettled');
    expect(world.raised.approvals[0]?.design).toContain('it is smaller than I thought');
    expect((await refusal(world.spec.approve(F1, {}, LEAD))).code).toBe('forbidden');
    await world.spec.approve(F1, { version: 1 }, OWNER);
    expect(world.task(F1).work.stage).toBe('work');
  });
  test('a jump past the spec: no older yes counts for it', async () => {
    const old = workSpecOf({
      version: 1,
      markdown: spec(LARGE),
      approved: { via: 'owner', at: '2020-01-01T00:00:00.000Z', by: 'owner' },
    });
    const world = await taken(ofFerret({ spec: old }), true, OWN);
    const { next } = await world.work.move(F1, { stage: 'work', reason: 'on with it', discovery: CLEAR() }, LEAD);
    expect(next).toContain('a yes to its design');
  });
  test('a find-out is done without the owner’s yes, and says so', async () => {
    const world = await taken(findOut(), true);
    await world.work.move(F1, { stage: 'done', reason: 'answered' }, LEAD);
    expect(world.task(F1).work.stage).toBe('done');
    expect(JSON.stringify(world.task(F1).history)).toContain('without a yes to its design');
  });
  test('while the owner is answering it is not taken back, and twice is once', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.fail.busy = true;
    expect((await refusal(world.service.withdraw(F1, { reason: 'x' }, LEAD))).code).toBe('blocked-by');
    delete world.fail.busy;
    await world.service.withdraw(F1, { reason: 'x' }, LEAD);
    expect((await world.service.withdraw(F1, { reason: 'x' }, LEAD)).next).toContain('before');
    expect((await refusal(world.service.withdraw(F2, { reason: 'x' }, LEAD))).code).toBe('not-found');
  });
  test('answered in the same moment: the answer stands', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    world.designs.change = async () => false;
    expect((await refusal(world.service.withdraw(F1, { reason: 'x' }, LEAD))).code).toBe('version-conflict');
  });
  test('nothing to take back', async () => {
    const world = designWorld([inDiscovery()]);
    expect((await refusal(world.service.withdraw(F1, { reason: 'x' }, LEAD))).code).toBe('invalid');
  });
  test('designs that cannot be read: the spec waits, and nobody is asked for that', async () => {
    const world = await taken(ofFerret(), false, OWN);
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    world.designs.broken = true;
    const { approval } = await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    expect(approval).toMatchObject({
      state: 'waiting-lead',
      reasons: [{ code: 'unread', text: 'its design cannot be read right now' }],
    });
    const refused = await world.spec.approve(F1, {}, LEAD).catch((error: unknown) => (error as Error).message);
    expect(refused).toContain('its design cannot be read right now');
  });
  test('one that was its lead’s to say yes to leaves nothing behind when it is taken back', async () => {
    const world = await taken(ofFerret(), false, OWN);
    await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD);
    expect((await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD)).approval.state).toBe('approved');
  });
});

describe('"Not now"', () => {
  test('the task stays where it stands, nothing on it waits for the owner, and the version may still get its yes', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.park(F1, 1, OWNER, 'a1');
    expect(world.task(F1).work.stage).toBe('discovery');
    expect(openNonCardBlocks(world.task(F1))).toEqual([]);
    expect((await world.view(F1, OWNER)).state).toBe('waits');
    expect(world.closed).toEqual([{ version: 1, reason: 'not-now' }]);
  });

  test('a task that is done stays done, and nothing on it waits for the owner any more', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    const handed = world.task(F1);
    world.store.cards.set(F1, { ...handed, laneId: 'done' as never, work: { ...handed.work, stage: 'done' } });
    await world.service.park(F1, 1, OWNER, 'a1');
    const after = world.task(F1);
    expect(after.work.stage).toBe('done');
    expect(openNonCardBlocks(after)).toEqual([]);
    expect(after.history.at(-1)).toMatchObject({ text: 'the owner does not decide on design version 1 now' });
    expect(world.closed).toEqual([{ version: 1, reason: 'not-now' }]);
    await world.service.park(F1, 1, OWNER, 'a2');
    expect(world.task(F1).history).toHaveLength(after.history.length);
  });
});

describe('a task that was dropped', () => {
  const dropped = async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.board.act(F1, { action: 'drop', reason: 'no garden' }, OWNER);
    return world;
  };
  test('no answer to its design brings it back, not even "Not now"', async () => {
    const world = await dropped();
    expect(await world.service.waitingFor(F1, 1)).toBe(false);
    expect((await refusal(world.service.park(F1, 1, OWNER, 'a1'))).code).toBe('version-conflict');
    expect((await refusal(world.service.approve(F1, { version: 1 }, OWNER))).message).toContain('was dropped');
    expect(world.task(F1).work.stage).toBe('dropped');
    expect(await world.service.waitingFor('F9' as TaskId, 1)).toBe(false);
  });
  test('back: a version that still waits is asked about, one that was decided is not', async () => {
    const world = await dropped();
    world.items.length = 0;
    expect(await world.service.back(F1, OWNER)).toBeUndefined();
    expect(world.items.map(each => each.version)).toEqual([1]);

    const decided = designWorld([inDiscovery()]);
    await decided.hand(F1, PAGES, LEAD);
    await decided.service.approve(F1, { version: 1 }, OWNER);
    decided.items.length = 0;
    expect(await decided.service.back(F1, OWNER)).toBeUndefined();
    expect(decided.items).toEqual([]);
  });
});

describe('a later change of an approved design', () => {
  const built = async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.approve(F1, { version: 1 }, OWNER);
    await world.spec.write(F1, { markdown: spec(LARGE) }, LEAD);
    await world.spec.approve(F1, { version: 1 }, OWNER);
    return world;
  };
  test('the approved one counts until the yes, nobody stops, and the task does not move', async () => {
    const world = await built();
    const stage = world.task(F1).work.stage;
    const { design } = await world.hand(F1, { ...PAGES, rain: '# Rain\n\nMore.\n' }, LEAD);
    expect(design).toMatchObject({ version: 2, state: 'waits', inForce: 1 });
    expect(world.items[1]?.inForce).toBe(1);
    expect(world.task(F1).work.stage).toBe(stage);
    await world.service.requireGo(world.task(F1), 'built', false);
    await world.service.approve(F1, { version: 2 }, OWNER);
    expect((await world.view(F1, OWNER)).inForce).toBe(2);
    expect((await world.view(F1, OWNER, 1)).state).toBe('older');
    expect(world.task(F1).work.stage).toBe(stage);
    expect(world.told.at(-1)).toMatchObject({ verb: 'approve', later: true });
  });
  test('a spec that names a page which changed since stands on an older design, until it is written again', async () => {
    const world = designWorld([inDiscovery()]);
    await world.hand(F1, PAGES, LEAD);
    await world.service.approve(F1, { version: 1 }, OWNER);
    const words = spec(LARGE).replace('something said', 'It stands on &F1/rain and &F1/start.');
    await world.spec.write(F1, { markdown: words }, LEAD);
    await world.spec.approve(F1, { version: 1 }, OWNER);
    await world.hand(F1, { ...PAGES, rain: '# Rain\n\nMore.\n' }, LEAD);
    // A version that waits changes nothing about the spec.
    expect((await world.view(F1, OWNER)).specOnOlder).toBeUndefined();
    await world.service.approve(F1, { version: 2 }, OWNER);
    // The clock of this world stands still: version 2 counts from a minute later.
    world.designs.countsSince(F1, 2, new Date(Date.parse(NOW) + 60_000).toISOString());
    expect((await world.view(F1, OWNER)).specOnOlder).toEqual({ version: 1, pages: ['rain'] });
    expect((await world.view(F1, LEAD, 1)).specOnOlder).toEqual({ version: 1, pages: ['rain'] });
    world.designs.countsSince(F1, 2, NOW);
    expect((await world.view(F1, OWNER)).specOnOlder).toBeUndefined();
  });
  test('"Not now" and "Change it" leave the work alone', async () => {
    const world = await built();
    const stage = world.task(F1).work.stage;
    await world.hand(F1, { ...PAGES, rain: '# Rain\n\nMore.\n' }, LEAD);
    await world.service.park(F1, 2, OWNER, 'a1');
    expect(world.task(F1).work.stage).toBe(stage);
    await world.service.change(F1, 2, 'no', OWNER, 'a2');
    expect((await world.view(F1, OWNER)).version).toBe(1);
    expect(await world.service.specAsks(F1)).toBeUndefined();
  });
});

describe('pages and pictures', () => {
  test('a part is given only to the task whose version names it', async () => {
    const world = designWorld([inDiscovery(), inDiscovery({ id: F2 })]);
    const sha = shaOf(PAGES.start);
    await world.send(F1, PAGES, LEAD);
    expect((await refusal(world.service.part(F1, sha))).code).toBe('not-found');
    await world.hand(F1, PAGES, LEAD);
    expect(await world.service.part(F1, sha)).toEqual({ kind: 'page', text: PAGES.start });
    expect((await refusal(world.service.part(F2, sha))).code).toBe('not-found');
    expect((await world.service.missing(F2, [sha], LEAD)).missing).toEqual([sha]);
    expect((await world.service.missing(F1, [sha, shaOf('x')], LEAD)).missing).toEqual([shaOf('x')]);
  });
  test('a picture nobody would see is refused with every place, one on its own line goes; nothing refused is kept', async () => {
    const world = designWorld([inDiscovery()]);
    await world.service.keepPart(
      F1,
      shaOf(PNG),
      { kind: 'picture', base64: Buffer.from(PNG).toString('base64') },
      LEAD,
    );
    const pictures = [{ path: 'pictures/bed.png', sha: shaOf(PNG), bytes: PNG.byteLength, type: 'png' as const }];
    const file = { content: { ...(await world.send(F1, PAGES, LEAD)), pictures } };
    expect((await refusal(world.service.hand(F1, file, LEAD))).message).toBe(
      `${PICTURE_ALONE} Not so here: no page shows pictures/bed.png`,
    );
    const shows = { start: '# A\n\n![bed](pictures/bed.png)\n', rain: '# B\n<img src="x.svg">\n![y][ref]\n' };
    for (const more of [{}, { draft: true as const }]) {
      const no = await refusal(world.hand(F1, shows, LEAD, more));
      expect([no.code, no.message]).toEqual([
        'invalid',
        `${PICTURE_ALONE} Not so here: start, line 3; rain, line 2; rain, line 3`,
      ]);
    }
    const many = await refusal(world.hand(F1, { start: `# A\n${'![x](y)\n'.repeat(12)}` }, LEAD));
    expect(many.message).toEndWith('start, line 11 and 2 more');
    expect(await world.service.view(F1, OWNER)).toBeNull();
    await world.hand(F1, { start: '# A\n\n```mermaid\ngraph TD\n```\n`![x](y)`\n' }, LEAD);
    expect((await world.service.view(F1, OWNER))?.version).toBe(1);
    // The page names it as words once more: the one line is named, though the other shows it.
    const both = { start: '# A\n\n![bed](pictures/bed.png)\n\nsee ![bed](pictures/bed.png)\n' };
    const twice = { content: { ...(await world.send(F1, both, LEAD)), pictures } };
    expect((await refusal(world.service.hand(F1, twice, LEAD))).message).toEndWith('Not so here: start, line 5');
    const alone = { start: '# A\n\n![bed](./pictures/bed.png)\n' };
    await world.service.hand(F1, { content: { ...(await world.send(F1, alone, LEAD)), pictures } }, LEAD);
    expect((await world.service.view(F1, OWNER))?.version).toBe(2);
  });
  test('a picture is what its bytes say', async () => {
    const world = designWorld([inDiscovery()]);
    const send = async (bytes: Uint8Array | string) =>
      await world.service.keepPart(
        F1,
        shaOf(bytes),
        { kind: 'picture', base64: Buffer.from(bytes).toString('base64') },
        LEAD,
      );
    await send(PNG);
    await send('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await refusal(send('<html><svg></svg></html>'))).message).toContain('no picture');
    // Cut off or damaged, a browser would show an empty box and call it drawn.
    for (const bytes of [
      PNG.subarray(0, 45),
      PNG.subarray(0, PNG.length - 20),
      PNG.map((byte, at) => (at === 45 ? byte ^ 1 : byte)),
    ]) {
      const no = await refusal(send(bytes));
      expect([no.code, no.message]).toEqual(['invalid', 'this picture is cut off or damaged: make it again']);
    }
    const list = await world.send(F1, { start: '# A\n\n![bed](pictures/bed.png)\n' }, LEAD);
    const picture = { path: 'pictures/bed.png', sha: shaOf(PNG), bytes: PNG.byteLength };
    const wrong = await refusal(
      world.service.hand(F1, { content: { ...list, pictures: [{ ...picture, type: 'jpeg' }] } }, LEAD),
    );
    expect(wrong.message).toContain('pictures/bed.png');
    await world.service.hand(F1, { content: { ...list, pictures: [{ ...picture, type: 'png' }] } }, LEAD);
    expect(await world.service.part(F1, shaOf(PNG))).toEqual({
      kind: 'picture',
      type: 'png',
      base64: Buffer.from(PNG).toString('base64'),
    });
  });
  test('bytes that are not what their name says, and a list that names what was not sent', async () => {
    const world = designWorld([inDiscovery()]);
    expect(
      (await refusal(world.service.keepPart(F1, shaOf('a'), { kind: 'page', text: 'b' }, LEAD))).message,
    ).toContain('sha-256');
    expect(
      (await refusal(world.service.keepPart(F1, shaOf('a\u0000'), { kind: 'page', text: 'a\u0000' }, LEAD))).code,
    ).toBe('invalid');
    const large = 'ü'.repeat(60 * 1024);
    expect(
      (await refusal(world.service.keepPart(F1, shaOf(large), { kind: 'page', text: large }, LEAD))).message,
    ).toContain('more than');
    const content = { pages: [{ id: 'a', title: 'A', sha: shaOf('a'), bytes: 1 }], pictures: [] };
    expect((await refusal(world.service.hand(F1, { content }, LEAD))).message).toContain('are not here');
  });
  test('a version nobody has', async () => {
    const world = designWorld([inDiscovery()]);
    expect((await refusal(world.service.view(F1, OWNER, 3))).code).toBe('not-found');
    await world.hand(F1, PAGES, LEAD);
    expect((await refusal(world.service.view(F1, OWNER, 3))).code).toBe('not-found');
  });
});

test('the owner’s reading: the newest text of a page wins, a page that left is not named, a ferret has none', async () => {
  const world = designWorld([inDiscovery()]);
  await world.hand(F1, PAGES, LEAD);
  const read = { page: 'start', sha: shaOf(PAGES.start) };
  expect((await world.view(F1, OWNER)).reads).toEqual([]);
  expect(await world.service.read(F1, read, OWNER)).toEqual({ ok: true });
  await world.service.read(F1, { page: 'rain', sha: shaOf(PAGES.rain) }, OWNER);
  const changed = `${PAGES.start}\nMore.\n`;
  await world.hand(F1, { start: changed }, LEAD);
  // The text that was read is another one now, and its page is still there to compare with.
  expect((await world.view(F1, OWNER)).reads).toEqual([{ ...read, at: NOW }]);
  expect(await world.service.part(F1, read.sha)).toEqual({ kind: 'page', text: PAGES.start });
  await world.service.read(F1, { page: 'start', sha: shaOf(changed) }, OWNER);
  expect((await world.view(F1, OWNER)).reads).toEqual([{ page: 'start', sha: shaOf(changed), at: NOW }]);
  expect((await world.view(F1, LEAD)).reads).toEqual([]);
  expect((await refusal(world.service.read(F1, read, LEAD))).code).toBe('forbidden');
  expect((await refusal(world.service.read(F1, { ...read, page: 'rain' }, OWNER))).code).toBe('not-found');
});

describe('the lead decides who says yes to a design', () => {
  const NOT_SAID = { topics: { A7: { autonomy: undefined, pinned: [] } } } as const;
  const HELPER: BoardCaller = { kind: 'ferret', ferret: 'child' };
  const lead = async (
    options: Parameters<typeof designWorld>[1] = {},
    task = inDiscovery(),
    pages: Record<string, string> = PAGES,
  ) => {
    const world = designWorld([task], { helpers: DIRECTORY, ...NOT_SAID, ...options });
    return { world, answer: await world.hand(F1, pages, LEAD) };
  };
  const notes = (world: ReturnType<typeof designWorld>): string[] =>
    world.task(F1).history.flatMap(event => (event.type === 'note' ? [event.text] : []));

  test('it waits with no approver, blocks nothing of the owner’s, and says how the yes is given', async () => {
    const { world, answer } = await lead({ seen: 'nowhere' });
    expect(answer.design).toMatchObject({ state: 'waits', approver: null, canApprove: false });
    expect(answer.next).toStartWith(
      'Version 1 waits for a yes. You decide who says yes: say yes yourself (fy task approve F1 --design)',
    );
    expect(world.task(F1).worldBlocks).toBeUndefined();
    expect(world.items).toHaveLength(1);
    expect((await world.view(F1, OWNER)).canApprove).toBe(true);
    // Nothing stops the lead: it reads what it went on without.
    expect((await world.work.move(F1, { stage: 'spec', discovery: CLEAR() }, LEAD)).next).toContain('its design');
  });
  test('its lead’s yes moves the task to its spec, takes the question back and stands in the story', async () => {
    const { world } = await lead();
    const { design, next } = await world.service.approve(F1, { version: 1 }, LEAD);
    expect(design).toMatchObject({ state: 'approved', inForce: 1, approver: null });
    expect(world.task(F1).work.stage).toBe('spec');
    expect(next).toContain('fy task spec F1');
    expect(notes(world)).toContain('its lead approved design version 1');
    expect(world.told).toEqual([]);
    expect((await world.view(F1, OWNER)).agenda).toBeUndefined();
    // Once more is no second yes, and a helper has none at all.
    expect((await world.service.approve(F1, { version: 1 }, LEAD)).design.state).toBe('approved');
    expect((await refusal(world.service.approve(F1, { version: 1 }, HELPER))).code).toBe('forbidden');
  });
  test('a find-out ends with it', async () => {
    const { world } = await lead({}, findOut());
    expect((await world.service.approve(F1, { version: 1 }, LEAD)).next).toBe('It counts now, and it is the result.');
    expect(world.task(F1).work.stage).toBe('done');
  });
  test('one of the four on any page, "Ask me first" and an answer other than yes stay the owner’s', async () => {
    const four = await lead({}, inDiscovery(), { ...PAGES, old: '# Old rows\n\nThe old rows are wiped for good.\n' });
    expect(four.answer.design).toMatchObject({ approver: 'owner', reasons: [{ code: 'the-four' }] });
    const asked = await lead({ topics: { A7: HE_ASKS } });
    const changed = await lead();
    await changed.world.service.change(F1, 1, 'smaller', OWNER, 'a1');
    await changed.world.hand(F1, { start: PAGES.start }, LEAD);
    const parked = await lead();
    await parked.world.service.park(F1, 1, OWNER, 'a1');
    for (const [{ world }, version] of [
      [four, 1],
      [asked, 1],
      [changed, 2],
      [parked, 1],
    ] as const) {
      const refused = await refusal(world.service.approve(F1, { version }, LEAD));
      expect(refused.message).toStartWith('only the owner approves the design of &F1 (');
    }
  });
  test('a design that came to the owner by a rule of before is its lead’s: told once, and its block is freed', async () => {
    const { world } = await lead();
    const [made] = world.designs.versions.get(F1) ?? [];
    const old = { ...made, approver: 'owner', body: { ...made?.body, reasons: [{ code: 'owner-idea', text: 'his' }] } };
    world.designs.versions.set(F1, [old as never]);
    const block = {
      kind: 'decision',
      on: null,
      freedBy: 'design-approval',
      since: NOW,
      note: 'the owner’s yes to design version 1 (design:F1:v1)',
    };
    world.store.cards.set(F1, { ...world.task(F1), worldBlocks: [block] } as Task);
    expect(await world.service.whoseYes(world.task(F1))).toEqual({ yes: 'lead', changed: true });
    expect(world.task(F1).worldBlocks?.every(each => each.freedAt !== undefined)).toBe(true);
    expect(await world.service.whoseYes(world.task(F1))).toEqual({ yes: 'lead' });
    await world.service.approve(F1, { version: 1 }, LEAD);
    expect(world.task(F1).work.stage).toBe('spec');
    expect(await world.service.whoseYes(world.task(F1))).toEqual({ yes: 'owner' });
    const four = await lead({}, { ...inDiscovery(), title: 'Delete the old records' });
    expect(await four.world.service.whoseYes(four.world.task(F1))).toEqual({ yes: 'owner' });
  });
  test('the owner who is answering just now comes first', async () => {
    const { world } = await lead();
    world.fail.busy = true;
    expect((await refusal(world.service.approve(F1, { version: 1 }, LEAD))).message).toContain(
      'the owner is just answering the design of &F1',
    );
  });
  test('the owner’s yes after the lead’s moves nothing: the work goes on, and what they wrote with it is told once', async () => {
    const { world } = await lead();
    await world.service.approve(F1, { version: 1 }, LEAD);
    const at = world.task(F1);
    world.store.cards.set(F1, { ...at, work: { ...at.work, stage: 'work' } });
    const late = async (words?: string) =>
      await world.service.approvedLate(F1, { version: 1, ...(words === undefined ? {} : { words }) }, OWNER, 'a9');
    expect(await late()).toBe('applied');
    expect(world.told).toEqual([]);
    expect([await late('make it blue'), await late('make it blue')]).toEqual(['applied', 'applied']);
    expect(world.task(F1).work.stage).toBe('work');
    expect(world.task(F1).clarifications.map(each => each.text)).toEqual(['make it blue']);
    expect(world.told[0]).toMatchObject({ verb: 'approve', note: 'make it blue', late: true, requestId: 'a9' });
    expect(await world.view(F1, OWNER)).toMatchObject({ state: 'approved' });
    // One that waits again has its question up; one that is gone has none.
    const ask = await world.service.pressedLate(F1, 1, OWNER);
    expect(await late('make it blue')).toEqual({ ask: ask as string });
    expect(await world.service.approvedLate(F1, { version: 7 }, OWNER, 'a9')).toBeUndefined();
  });
  test('its yes to a later version counts for the pages that changed, and moves nothing', async () => {
    const { world } = await lead();
    await world.service.approve(F1, { version: 1 }, LEAD);
    await world.hand(F1, { ...PAGES, rain: '# Rain\n\nMore.\n' }, LEAD);
    const { design, next } = await world.service.approve(F1, { version: 2 }, LEAD);
    expect(design).toMatchObject({ state: 'approved', inForce: 2 });
    expect(next).toBe('It counts now: look at what the spec of &F1 says about the changed pages.');
    expect(world.task(F1).work.stage).toBe('spec');
  });
  test('its yes that could not be written leaves the owner’s question up, whatever went wrong', async () => {
    const full = await lead();
    full.world.designs.change = async () => Promise.reject(new Error('the disk is full'));
    await expect(full.world.service.approve(F1, { version: 1 }, LEAD)).rejects.toThrow('the disk is full');
    const torn = await lead();
    torn.world.designs.parts.delete(`${F1} ${shaOf(PAGES.rain)}`);
    await refusal(torn.world.service.approve(F1, { version: 1 }, LEAD));
    for (const { world } of [full, torn]) {
      expect((await world.view(F1, OWNER)).agenda).toBe('A1');
      expect(world.task(F1).work.stage).toBe('discovery');
    }
  });
  test('asking for changes and "Not now" are the owner’s alone, its lead’s too', async () => {
    const { world } = await lead();
    for (const said of [world.service.change(F1, 1, 'smaller', LEAD, 'a1'), world.service.park(F1, 1, LEAD, 'a2')])
      expect((await refusal(said)).message).toBe('only the owner approves the design of &F1');
    expect((await world.view(F1, OWNER)).state).toBe('waits');
  });
  test('the owner’s Change a moment after the lead’s yes wins: the version waits for them again, and its question is up', async () => {
    const { world } = await lead();
    await world.service.approve(F1, { version: 1 }, LEAD);
    const ask = await world.service.pressedLate(F1, 1, OWNER);
    expect(ask).toBe((await world.view(F1, OWNER)).agenda as string);
    expect(await world.service.pressedLate(F1, 1, OWNER)).toBe(ask as string);
    expect(await world.view(F1, OWNER)).toMatchObject({ state: 'waits', approver: 'owner' });
    expect(world.task(F1).work.stage).toBe('discovery');
    await world.service.change(F1, 1, 'smaller', OWNER, 'a1');
    expect(world.told).toMatchObject([{ verb: 'change', words: 'smaller' }]);
    expect(await world.service.pressedLate(F1, 1, OWNER)).toBeUndefined();
  });
});
