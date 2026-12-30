/**
 * WHAT `fy task answer` AND `fy task unknown` SAY NO TO, AND WHAT HAPPENS WHEN THE TASK CHANGES MEANWHILE (docs/board.md "The end of a Discovery").
 * Each row reads the sentence a ferret gets and what is stored after it. The ordinary ways are in answer.test.ts.
 */
import { describe, expect, it } from 'bun:test';
import { MAX_ASKED_DISCOVERIES, MAX_NEXT_TASKS, type Task, type TaskId } from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { boardTask } from '../../support/board.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const F1 = 'F1' as TaskId;
const F2 = 'F2' as TaskId;
type World = ReturnType<typeof workWorld>;
type Over = Omit<Partial<Task>, 'work'> & { readonly work?: Partial<Task['work']> };

const quick = (kind: 'find-out' | 'make', size: 'tiny' | 'medium') => ({
  ...triage({ kind, size }),
  quick: true as const,
});
/** A Discovery at work. */
const discovery = ({ work, ...over }: Over = {}): Task =>
  boardTask({
    id: 'F1',
    title: 'Make the list faster',
    ...over,
    work: { kind: 'find-out', stage: 'work', triage: quick('find-out', 'medium'), ...work },
  });
/** A tiny task at work that asked for the Discovery F2. */
const tiny = ({ work, ...over }: Over = {}): Task =>
  boardTask({
    id: 'F1',
    title: 'Tidy the list',
    assignee: 'lead',
    ...over,
    work: { kind: 'make', stage: 'work', triage: quick('make', 'tiny'), asks: [F2], ...work },
  });
/** The Discovery F2 under it, done with `text`. */
const ended = (text: string): Task =>
  discovery({
    ...{ id: 'F2', title: 'What stands in the way', parent: { id: 'F1' } },
    work: { stage: 'done', answer: { text, at: '2026-09-01T10:00:00.000Z', by: 'lead' } as never },
  });
const DELETES = 'We must delete the old accounts first.';
const NEXT = { kind: 'make' as const, title: 'Small pictures first', change: 'the list loads a small picture' };

const stored = (world: World, id: TaskId): Task => {
  const task = world.store.cards.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
};
/** The words it was refused with; nothing of the store may have moved. */
const refusal = async (world: World, work: () => Promise<unknown>): Promise<string> => {
  const before = structuredClone([...world.store.cards.values()]);
  try {
    await work();
  } catch (error) {
    if (!(error instanceof BoardError)) throw error;
    expect([...world.store.cards.values()]).toEqual(before);
    return error.message;
  }
  throw new Error('it was not refused');
};
/** Somebody else changes a task right after it was read, before the write that was decided on it. */
const meanwhile = (world: World, read: 'get' | 'many', change: () => void): void => {
  const { store } = world;
  const original = store[read].bind(store) as (asked: never) => Promise<never>;
  let once = true;
  Object.assign(store, {
    [read]: async (asked: never) => {
      const found = await original(asked);
      if (once) change();
      once = false;
      return found;
    },
  });
};

describe('an answer that is refused', () => {
  it('should ask for the words of a Discovery that has none yet, though next tasks came along', async () => {
    const world = workWorld([discovery()]);
    expect(await refusal(world, () => world.answers.answer(F1, { next: [NEXT] }, LEAD))).toBe(
      'say what was found: fy task answer F1 --text "<the answer>"',
    );
  });

  it('should make no more next tasks than a Discovery may have, and none of a line that goes over', async () => {
    const made = Array.from({ length: MAX_NEXT_TASKS }, (_, at) => `F${String(at + 10)}` as TaskId);
    const world = workWorld([
      discovery({ work: { next: made } }),
      ...made.map(id => boardTask({ id, title: `Bed ${id}` })),
    ]);
    const said = await refusal(world, () => world.answers.answer(F1, { answer: 'It is.', next: [NEXT] }, LEAD));
    expect(said).toContain(`would have more than ${String(MAX_NEXT_TASKS)} next tasks: put some of them together`);
  });

  it('should not end while a Discovery it asked for itself is open, and end once that is over', async () => {
    const world = workWorld([discovery()]);
    const { made } = await world.answers.unknown(F1, { question: 'Who reads the list?', size: 'small' }, LEAD);
    const child = made[0]?.id as TaskId;
    const answer = async () => await world.answers.answer(F1, { answer: 'It is.', next: [NEXT] }, LEAD);
    expect(await refusal(world, answer)).toBe(`&F1 waits for &${child}: end that first (nothing was written)`);
    await world.answers.answer(child, { answer: 'The neighbours.', next: [] }, LEAD);
    await answer();
    expect(stored(world, F1).work.stage).toBe('done');
  });

  it('should say to read again when somebody added next tasks between the read and the write', async () => {
    const twin = boardTask({ id: 'F9', title: NEXT.title });
    const world = workWorld([discovery({ work: { next: [F2] } }), boardTask({ id: 'F2', title: 'Bed one' }), twin]);
    meanwhile(world, 'many', () => {
      world.store.cards.set(F1, discovery({ work: { next: [F2, 'F9' as TaskId] } }));
    });
    let said = '';
    await world.answers.answer(F1, { answer: 'It is.', next: [NEXT] }, LEAD).catch((error: Error) => {
      said = error.message;
    });
    expect(said).toContain('the task changed while you were writing it; read it again and retry');
    expect(stored(world, F1).work).toMatchObject({ stage: 'work', next: ['F2', 'F9'] });
    expect(world.store.cards.size).toBe(3);
  });

  it('should end the Discovery all the same when its design waits or cannot be read, and say in its story what it ended without', async () => {
    const refusing = (error: Error): World =>
      workWorld([discovery()], {
        designGo: async () => {
          throw error;
        },
      });
    const notes = (world: World): string[] =>
      stored(world, F1).history.flatMap(event => (event.type === 'note' ? [event.text] : []));
    // A design that waits, and one that cannot be read, hold nobody back: a lead ends it, and the story says it ended without the yes.
    for (const error of [new BoardError('blocked-by', 'the design has no page yet'), new Error('the disk is gone')]) {
      const world = refusing(error);
      await world.answers.answer(F1, { answer: 'It is.', next: [] }, LEAD);
      expect(stored(world, F1).work.stage).toBe('done');
      expect(notes(world)).toContain('ended without the owner’s yes to its design');
    }
    // With the yes there is nothing to say.
    const agreed = workWorld([discovery()], { designGo: async () => undefined });
    await agreed.answers.answer(F1, { answer: 'It is.', next: [] }, LEAD);
    expect(stored(agreed, F1).work.stage).toBe('done');
    expect(notes(agreed).join()).not.toContain('ended without');
  });
});

describe('the next tasks of an answer', () => {
  it('should not make one again that was dropped, and say why', async () => {
    const gone = boardTask({
      id: 'F2',
      title: 'small  PICTURES first',
      dropped: { reason: 'no', at: '2026-09-01T10:00:00.000Z' },
    });
    const world = workWorld([discovery({ work: { next: [F2] } }), gone]);
    const answered = await world.answers.answer(F1, { answer: 'It is the pictures.', next: [NEXT] }, LEAD);
    expect(answered.made).toEqual([]);
    expect(answered.next).toContain(
      '"Small pictures first" is &F2, and it was dropped: give the new one another title',
    );
    expect(stored(world, F1).work).toMatchObject({ stage: 'done', next: ['F2'] });
  });

  it('should stand beside a Discovery that is itself under a task, never under the Discovery', async () => {
    const above = boardTask({ id: 'F5', work: { kind: 'make', stage: 'work', triage: triage() } });
    const world = workWorld([above, discovery({ parent: { id: 'F5' } })]);
    const { made } = await world.answers.answer(F1, { answer: 'It is.', next: [NEXT] }, LEAD);
    expect(stored(world, made[0]?.id as TaskId)).toMatchObject({ parent: { id: 'F5' }, work: { stage: 'triage' } });
    // The task above did not ask for it on its way: it is not judged by this answer.
    expect(stored(world, 'F5' as TaskId).work.stage).toBe('work');
    expect(world.notTiny).toEqual([]);
  });
});

describe('a Discovery that its ferret ends by a plain done', () => {
  it('should be over with the words of the done as its answer', async () => {
    const world = workWorld([discovery({ assignee: 'lead' })]);
    await world.ports.focus.setFocus('lead', { id: F1 });
    await world.board.signalDone('lead', 'It is the pictures.');
    expect(stored(world, F1).work).toMatchObject({
      stage: 'done',
      answer: { text: 'It is the pictures.', by: 'lead' },
    });
  });
});

describe('something unknown that is refused', () => {
  it.each<[string, Over]>([
    ['is done', { work: { stage: 'done' } }],
    ['failed', { work: { stage: 'failed' } }],
    ['was dropped', { dropped: { reason: 'no', at: '2026-09-01T10:00:00.000Z' } }],
  ])('should open nothing on a task that %s', async (_what, over) => {
    const world = workWorld([tiny(over)]);
    const ask = async () => await world.answers.unknown(F1, { question: 'Who reads it?', size: 'small' }, LEAD);
    expect(await refusal(world, ask)).toBe('&F1 is over: a new question is a new task (fy task new)');
  });

  it('should open no more than a task may have, and say what to do instead', async () => {
    const asks = Array.from({ length: MAX_ASKED_DISCOVERIES }, (_, at) => `F${String(at + 10)}` as TaskId);
    const world = workWorld([tiny({ work: { asks } })]);
    const ask = async () => await world.answers.unknown(F1, { question: 'Who reads it?', size: 'small' }, LEAD);
    expect(await refusal(world, ask)).toBe(
      `&F1 had ${String(MAX_ASKED_DISCOVERIES)} Discoveries already: put this question to one that is open, or triage &F1 again as a Discovery (nothing was written)`,
    );
  });

  it('should send a helper that meets one on its part to its lead: no task is made, and its part goes on', async () => {
    const part = tiny({
      ...{ id: 'F2', title: 'Read the clock', assignee: 'child', parent: { id: 'F1' } },
      work: { asks: [], origin: { kind: 'part', of: F1 } },
    });
    const world = workWorld([tiny({ work: { asks: [] } }), part], {
      helpers: { leadOf: async id => (id === 'child' ? 'lead' : undefined), addressOf: async () => 'wren' },
    });
    const child: BoardCaller = { kind: 'ferret', ferret: 'child' };
    const ask = async () => await world.answers.unknown(F2, { question: 'Which clock counts?', size: 'small' }, child);
    const said = await refusal(world, ask);
    expect(said).toContain('open a Discovery');
    expect(said).toContain('fy send wren');
    expect(stored(world, F2).work).toMatchObject({ stage: 'work', asks: [] });
    // Its lead may: the same words open it.
    await world.answers.unknown(F2, { question: 'Which clock counts?', size: 'small' }, LEAD);
    expect(world.store.cards.size).toBe(3);
  });

  it('should be one Discovery when the same request comes twice', async () => {
    const world = workWorld([tiny({ work: { asks: [] } })]);
    const ask = async () => await world.answers.unknown(F1, { question: 'Who reads it?', size: 'small' }, LEAD, 'r1');
    const [first, again] = [await ask(), await ask()];
    expect(again.made).toEqual(first.made);
    expect(world.store.cards.size).toBe(2);
  });
});

describe('a tiny task that is judged again by an answer', () => {
  it('should be judged at its own done when nobody judged it yet: it goes to its spec and does not end', async () => {
    const world = workWorld([tiny(), ended(DELETES)]);
    expect(await world.answers.isNotTiny(stored(world, F1))).toBe(true);
    expect(stored(world, F1).work.stage).toBe('spec');
    expect(stored(world, F1).work.triage?.quick).toBeUndefined();
    expect(world.notTiny.join(' ')).toContain('change nothing before that has the owner');
  });

  it.each<[string, Over, string]>([
    ['asked for nothing', { work: { asks: [] } }, DELETES],
    ['is not tiny', { work: { triage: triage() } }, DELETES],
    ['has an answer that is none of the four', {}, 'The blue one.'],
  ])('should stay as it is when it %s', async (_what, over, text) => {
    const world = workWorld([tiny(over), ended(text)]);
    expect(await world.answers.isNotTiny(stored(world, F1))).toBe(false);
    expect(stored(world, F1)).toEqual(tiny(over));
  });

  it('should be left alone when it was finished in the meantime', async () => {
    const world = workWorld([tiny(), ended(DELETES)]);
    const finished = tiny({ work: { stage: 'done' } });
    meanwhile(world, 'get', () => void world.store.cards.set(F1, finished));
    expect(await world.answers.judgeAgain(ended(DELETES))).toBeUndefined();
    expect(stored(world, F1)).toEqual(finished);
    expect(world.notTiny).toEqual([]);
  });

  it('should move no further when it was dropped in the meantime, and keep why it was not tiny', async () => {
    const world = workWorld([tiny(), ended(DELETES)]);
    const dropped = { reason: 'not wanted', at: '2026-09-01T10:00:00.000Z' };
    meanwhile(world, 'get', () => void world.store.cards.set(F1, tiny({ dropped })));
    await world.answers.judgeAgain(ended(DELETES));
    const after = stored(world, F1);
    expect(after.work.stage).toBe('work');
    expect(after.dropped).toEqual(dropped);
    expect(after.history.at(-1)).toMatchObject({ type: 'note' });
    expect(JSON.stringify(after.history.at(-1))).toContain('is not tiny any more');
  });

  it('should not lose the answer when the task above cannot be read: it warns, and the answer stands', async () => {
    const world = workWorld([tiny(), ended(DELETES)]);
    Object.assign(world.store, { get: async () => Promise.reject(new Error('the disk is slow')) });
    expect(await world.answers.judgeAgain(ended(DELETES))).toBeUndefined();
    expect(world.warned.join(' ')).toContain('&F2 was not judged again: Error: the disk is slow');
    expect(stored(world, F1)).toEqual(tiny());
  });
});
