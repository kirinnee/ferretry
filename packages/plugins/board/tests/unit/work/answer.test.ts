import { describe, expect, it } from 'bun:test';
import { discoveriesOf, PrLinkSchema, type Task, type TaskId } from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { AGENT_ASK, boardTask, DIRECTORY, NOW } from '../../support/board.ts';
import { TOPIC, workWorld } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
type World = ReturnType<typeof workWorld>;

const DISCOVERY = triage({ kind: 'find-out', size: 'medium', risk: { level: 'medium', tags: ['data'] } });

/** The owner's own wish as a Discovery at work, on a topic. */
const discovery = (over: Partial<Task> = {}, work: Partial<Task['work']> = {}): Task =>
  boardTask({
    id: 'F1',
    title: 'Make the list faster',
    visibility: 'public',
    work: { kind: 'find-out', stage: 'work', triage: { ...DISCOVERY, quick: true }, topic: TOPIC, ...work },
    ...over,
  });

const stored = (world: World, id: string): Task => {
  const task = world.store.cards.get(id as TaskId);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};
const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof BoardError) return error.message;
    throw error;
  }
  throw new Error('it was not refused');
};
const NEXT = [
  { kind: 'make' as const, title: 'Small pictures first', change: 'the list loads a small picture' },
  { kind: 'watch' as const, title: 'List time stays low', change: 'looks at the time each day' },
];

describe('the end of a Discovery', () => {
  it('should store the answer, end it and make every next task in one write, each untriaged and with the wish', async () => {
    const wish = discovery();
    const world = workWorld([wish]);

    const answered = await world.answers.answer(F1, { answer: 'Pictures are loaded whole.', next: NEXT }, LEAD, 'r1');

    const made = answered.made.map(each => stored(world, each.id));
    expect(stored(world, 'F1').work).toMatchObject({
      stage: 'done',
      answer: { text: 'Pictures are loaded whole.', by: 'lead' },
      next: made.map(each => each.id),
    });
    expect(made.map(each => [each.title, each.work.kind, each.work.stage, each.work.triage])).toEqual([
      ['Small pictures first', 'make', 'triage', undefined],
      ['List time stays low', 'watch', 'triage', undefined],
    ]);
    for (const [at, each] of made.entries()) {
      expect(each.parent).toBeNull();
      expect(each.ask).toEqual(wish.ask);
      expect(each.askedBy).toBe('person');
      expect(each.visibility).toBe('public');
      expect(each.owner).toBe(wish.owner);
      expect(each.work.topic).toEqual(TOPIC);
      expect(each.work.origin).toEqual({
        kind: 'discovery',
        of: 'F1',
        change: NEXT[at]?.change ?? '',
        risk: { level: 'medium', tags: ['data'] },
      });
      expect(discoveriesOf(each.work)).toEqual(['F1']);
    }
    expect(answered.card.goesOn).toEqual({ open: 2, total: 2 });
  });

  it('should end one that was triaged with inquiries and nothing that blocks, by its answer or by the owner', async () => {
    const survey = triage({
      kind: 'find-out',
      size: 'large',
      clarity: clarity({ approachKnown: false }),
      discovery: ['survey'],
    });
    const open = boardTask({ id: 'F1', assignee: 'lead' });
    const world = workWorld([open]);
    await world.work.triage(F1, { triage: survey }, LEAD);
    expect(stored(world, 'F1').work.stage).toBe('work');
    await world.answers.answer(F1, { answer: 'Three ways are used.', next: [] }, LEAD);
    expect(stored(world, 'F1').work.stage).toBe('done');

    const his = workWorld([open]);
    await his.work.triage(F1, { triage: survey }, LEAD);
    await his.work.move(F1, { stage: 'done', reason: 'Good.' }, { kind: 'owner' });
    expect(stored(his, 'F1').work.stage).toBe('done');
  });

  it('should make nothing twice: the same request is a replay, and the same titles again add nothing', async () => {
    const world = workWorld([discovery()]);
    const request = { answer: 'It is the pictures.', next: NEXT };
    const first = await world.answers.answer(F1, request, LEAD, 'r1');
    const replay = await world.answers.answer(F1, request, LEAD, 'r1');
    const again = await world.answers.answer(F1, request, LEAD, 'r2');

    expect(replay.made).toEqual(first.made);
    expect(again.made).toEqual([]);
    expect(again.next).toContain('nothing was changed');
    expect(world.store.cards.size).toBe(3);
  });

  it('should say that the first line of a next task stands when another one is given', async () => {
    const world = workWorld([discovery()]);
    await world.answers.answer(F1, { answer: 'It is the pictures.', next: NEXT }, LEAD);
    const again = await world.answers.answer(F1, { next: [{ ...NEXT[0]!, change: 'something else' }] }, LEAD);
    expect(again.next).toContain('its first line stands: "the list loads a small picture"');
  });

  it('should take one more next task alone on a Discovery that is done, and keep its answer', async () => {
    const world = workWorld([discovery()]);
    await world.answers.answer(F1, { answer: 'It is the pictures.', next: [] }, LEAD);
    const later = await world.answers.answer(F1, { next: [NEXT[0]!] }, LEAD);
    expect(later.made).toHaveLength(1);
    expect(stored(world, 'F1').work.answer?.text).toBe('It is the pictures.');
    expect(stored(world, 'F1').work.stage).toBe('done');
  });

  it('should not count a next task that ended as open, whichever way it ended', async () => {
    const world = workWorld([discovery()]);
    const { made } = await world.answers.answer(F1, { answer: 'It is the pictures.', next: NEXT }, LEAD);
    const [one, two] = made.map(each => stored(world, each.id));
    world.store.cards.set(one!.id, { ...one!, dropped: { reason: 'no', at: one!.createdAt } });
    world.store.cards.set(two!.id, { ...two!, work: { ...two!.work, stage: 'done' } });
    expect((await world.board.view(F1)).card.goesOn).toEqual({ open: 0, total: 2 });
  });

  it('should keep the old text in the story when a better one comes, and the first text when a person ended it', async () => {
    const world = workWorld([discovery()]);
    await world.answers.answer(F1, { answer: 'It is the pictures.', next: [] }, LEAD);
    await world.answers.answer(F1, { answer: 'It is the pictures: nine times.', next: [] }, LEAD);
    expect(stored(world, 'F1').work.answer?.text).toBe('It is the pictures: nine times.');
    expect(
      stored(world, 'F1').history.some(e => e.type === 'note' && e.text === 'the answer before: It is the pictures.'),
    ).toBe(true);

    const ended = workWorld([discovery()]);
    await ended.work.move(F1, { stage: 'done', reason: 'Good, it is the pictures.' }, { kind: 'owner' });
    await ended.answers.answer(F1, { answer: 'And the names.', next: [] }, LEAD);
    expect(stored(ended, 'F1').work.answer).toMatchObject({
      text: 'Good, it is the pictures.',
      later: [{ text: 'And the names.', by: 'lead' }],
    });
  });

  it.each<[string, Partial<Task>, Partial<Task['work']>, string]>([
    ['nobody triaged', {}, { stage: 'triage', triage: undefined }, 'fy task triage F1'],
    ['is a Make', {}, { kind: 'make' }, 'only a Discovery ends with an answer'],
    ['is parked', {}, { stage: 'parked', resumeTo: 'work' }, 'is at parked'],
    ['failed', {}, { stage: 'failed' }, 'is at failed'],
    ['was dropped', { dropped: { reason: 'no', at: '2026-09-01T10:00:00.000Z' } }, {}, 'is at dropped'],
  ])('should refuse a task that %s, and write nothing', async (_what, over, work, words) => {
    const world = workWorld([discovery(over, work)]);
    expect(await refusal(world.answers.answer(F1, { answer: 'It is.', next: NEXT }, LEAD))).toContain(words);
    expect(world.store.cards.size).toBe(1);
  });

  it('should end while a design waits and when a pull request hangs on it, and say what it ended without', async () => {
    const waits = workWorld([discovery()], {
      designGo: async () => {
        throw new BoardError('blocked-by', 'version 1 waits for the owner’s yes');
      },
    });
    await waits.answers.answer(F1, { answer: 'It is.', next: [] }, LEAD);
    expect(stored(waits, 'F1').work.stage).toBe('done');
    expect(JSON.stringify(stored(waits, 'F1').history)).toContain('without the owner’s yes to its design');

    const pr = PrLinkSchema.parse({
      repo: 'pebble/garden',
      number: 7,
      url: 'https://github.com/pebble/garden/pull/7',
      state: 'merged',
      draft: false,
      checks: 'passing',
      checksRevision: 'a'.repeat(40),
      mergeSha: 'a'.repeat(40),
      mergedAt: NOW,
      polledAt: NOW,
      releasedIn: null,
    });
    const links = { prs: [pr], branch: null, commits: [], docs: [] };
    const changed = () => workWorld([discovery({ links })]);
    const answered = changed();
    await answered.answers.answer(F1, { answer: 'It is.', next: [] }, LEAD);
    const moved = changed();
    await moved.work.move(F1, { stage: 'done', reason: 'It is.' }, LEAD);
    for (const world of [answered, moved]) {
      expect(stored(world, 'F1').work.stage).toBe('done');
      expect(JSON.stringify(stored(world, 'F1').history)).toContain('a yes to the change its pull request makes');
    }
    // A helper that only holds it is still held: it tells its lead.
    const helped = workWorld([discovery({ assignee: 'child', links })], { helpers: DIRECTORY });
    const move = helped.work.move(F1, { stage: 'done', reason: 'It is.' }, { kind: 'ferret', ferret: 'child' });
    expect(await refusal(move)).toContain('&F1 is a Discovery, and a pull request hangs on it, so it changed something');
    expect(stored(helped, 'F1').work.stage).toBe('work');
  });

  it('should take the words of a plain done as the answer', async () => {
    const world = workWorld([discovery({ assignee: 'lead' })]);
    await world.work.move(F1, { stage: 'done', reason: 'It is the pictures.' }, LEAD);
    expect(stored(world, 'F1').work.answer).toMatchObject({ text: 'It is the pictures.', by: 'lead' });
  });
});

describe('something unknown on the way', () => {
  const make = (over: Partial<Task> = {}, record = triage({ size: 'tiny' })): Task =>
    boardTask({
      id: 'F1',
      assignee: 'lead',
      work: { kind: 'make', stage: 'work', triage: { ...record, quick: true } },
      ...over,
    });

  it('should put a Discovery at work under the task, and the task waits for it and stays where it is', async () => {
    const world = workWorld([make()]);
    const asked = await world.answers.unknown(
      F1,
      { question: 'Which key does the old printer use?', size: 'small' },
      LEAD,
    );

    const [child] = asked.made.map(each => stored(world, each.id));
    expect(child).toMatchObject({ parent: { id: 'F1' }, assignee: 'lead', askedBy: 'agent', visibility: 'private' });
    expect(child?.work).toMatchObject({ kind: 'find-out', stage: 'work' });
    expect(stored(world, 'F1').work).toMatchObject({ stage: 'work', asks: [child?.id] });
    expect(asked.card.blockedBy.map(each => each.id)).toEqual([child!.id]);
    expect(asked.next).toContain(`fy task answer ${child?.id}`);

    const again = await world.answers.unknown(
      F1,
      { question: 'Which key does the old printer use?', size: 'small' },
      LEAD,
    );
    expect(again.made).toEqual([]);
    expect(world.store.cards.size).toBe(2);
  });

  it('should free the task by the answer, and leave a tiny one tiny when the answer is none of the four', async () => {
    const world = workWorld([make()]);
    const { made } = await world.answers.unknown(
      F1,
      { question: 'Which key does the old printer use?', size: 'small' },
      LEAD,
    );
    await world.answers.answer(made[0]!.id, { answer: 'The blue one.', next: [] }, LEAD);
    expect((await world.board.view(F1)).card.blockedBy).toEqual([]);
    expect(stored(world, 'F1').work.triage?.quick).toBe(true);
    expect(world.notTiny).toEqual([]);
  });

  it.each(['make', 'act'] as const)(
    'should send a tiny %s to its plan when the answer is one of the four',
    async kind => {
      const world = workWorld([
        make({ work: { kind, stage: 'work', triage: { ...triage({ kind, size: 'tiny' }), quick: true } } }),
      ]);
      const { made } = await world.answers.unknown(F1, { question: 'What stands in the way?', size: 'small' }, LEAD);
      const ended = await world.answers.answer(
        made[0]!.id,
        { answer: 'We must delete the old accounts first.', next: [] },
        LEAD,
      );
      expect(stored(world, 'F1').work.triage?.quick).toBeUndefined();
      expect(world.notTiny.join(' ')).toContain('is not tiny any more');
      expect(ended.next).toContain('fy task spec F1 --file');
    },
  );
});

describe('the triage of a next task', () => {
  const next = (over: Partial<Task> = {}, change = 'the list loads a small picture'): Task =>
    boardTask({
      id: 'F2',
      title: 'Small pictures first',
      ask: AGENT_ASK,
      work: {
        kind: 'make',
        stage: 'triage',
        origin: { kind: 'discovery', of: 'F1', change, risk: { level: 'medium', tags: ['data'] } },
      },
      ...over,
    });
  const F2 = 'F2' as TaskId;

  it('should keep the risk of the wish until somebody says why it is less', async () => {
    const world = workWorld([discovery({}, { stage: 'done' }), next()]);
    const record = triage({ size: 'tiny' });
    expect(await refusal(world.work.triage(F2, { triage: record }, LEAD))).toContain('--less-risk');
    await world.work.triage(F2, { triage: record, lessRisk: 'it only reads the pictures' }, LEAD);
    expect(stored(world, 'F2').work.stage).toBe('work');
  });

  it('should read what it changes for the four', async () => {
    const world = workWorld([discovery({}, { stage: 'done' }), next({}, 'delete the old accounts table')]);
    const said = await refusal(world.work.triage(F2, { triage: triage({ size: 'tiny' }), lessRisk: 'small' }, LEAD));
    expect(said).toContain('which always gets a plan first');
  });

  it('should never begin it, or what stands under it, by itself as a part of a task further up', async () => {
    const lead = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work', triage: triage() } });
    const world = workWorld([
      lead,
      next({ parent: { id: 'F1' } }),
      boardTask({ id: 'F3', ask: AGENT_ASK, parent: { id: 'F2' } }),
    ]);
    expect(await world.work.quickStart(F2, { kind: 'ferret', ferret: 'helper' })).toBeNull();
    expect(await world.work.quickStart('F3' as TaskId, { kind: 'ferret', ferret: 'helper' })).toBeNull();
    expect(stored(world, 'F3').work.stage).toBe('triage');
  });
});

describe('what the answers of a triage come to', () => {
  it('should refuse a make with a blocking unknown with the command that makes it a Discovery, and take that command', async () => {
    const world = workWorld([boardTask({ id: 'F1' })]);
    const unknown = triage({ clarity: clarity({ noBlockingUnknowns: false }) });
    const said = await refusal(world.work.triage(F1, { triage: unknown }, LEAD));
    expect(said).toContain('fy task triage F1 --kind discovery --size small --risk low');
    expect(stored(world, 'F1').work.triage).toBeUndefined();

    await world.work.triage(F1, { triage: triage({ kind: 'find-out' }) }, LEAD);
    expect(stored(world, 'F1').work).toMatchObject({ kind: 'find-out', stage: 'work' });
    expect(world.store.cards.size).toBe(1);
  });

  it('should send a make with a no that blocks nothing to its spec', async () => {
    const world = workWorld([boardTask({ id: 'F1' })]);
    const moved = await world.work.triage(F1, { triage: triage({ clarity: clarity({ easyToUndo: false }) }) }, LEAD);
    expect(moved.route).toBe('spec');
  });

  it('should let a tiny sub-task wait in Triage until the task above it is at work, and begin with it', async () => {
    const above = boardTask({ id: 'F1', work: { kind: 'make', stage: 'spec', triage: triage() } });
    const world = workWorld([above, boardTask({ id: 'F2', ask: AGENT_ASK, assignee: 'lead', parent: { id: 'F1' } })]);
    const F2 = 'F2' as TaskId;
    const moved = await world.work.triage(F2, { triage: triage({ size: 'tiny' }) }, LEAD);
    expect(moved.next).toContain('waits in Triage');
    expect(stored(world, 'F2').work.stage).toBe('triage');

    world.store.cards.set(F1, { ...above, work: { ...above.work, stage: 'work' } });
    const begun = await world.work.move(F2, { stage: 'work' }, LEAD);
    expect(begun.next ?? '').not.toContain('without');
    expect(stored(world, 'F2').work.stage).toBe('work');
  });
});
