import { describe, expect, test } from 'bun:test';
import { type DesignComment, type DesignUnsent, MAX_DESIGN_COMMENTS, type TaskId } from '../../../contract/index.ts';
import { designLine } from '../../../daemon/design-wiring.ts';
import { type BoardCaller, BoardError } from '../../../daemon/lib/board/index.ts';
import { commentLines } from '../../../daemon/lib/work/design-comment-rules.ts';
import { boardTask } from '../../support/board.ts';
import { designWorld, shaOf } from '../../support/design-world.ts';
import { TOPIC } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const OWNER: BoardCaller = { kind: 'owner' };
const LEAD: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const STRANGER: BoardCaller = { kind: 'ferret', ferret: 'stranger' };
const F1 = 'F1' as TaskId;
const PAGES = { start: '# The garden\n\nHow it shall be.\n', rain: '# Rain\n\nOnce a day.\n' };

const discovery = () =>
  boardTask({
    askedBy: 'person',
    work: {
      kind: 'make',
      stage: 'discovery',
      triage: triage({ size: 'large', clarity: clarity({ approachKnown: false }), discovery: ['survey'] }),
      topic: TOPIC,
      discovery: { outcome: null, assumptions: [] },
    },
  });
const refusal = async (work: Promise<unknown>): Promise<BoardError> =>
  await work.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => {
      if (error instanceof BoardError) return error;
      throw error;
    },
  );
const NOTHING: DesignUnsent = { words: 'not there', at: '2026-12-28T09:00:00.000Z' };
const world = async () => {
  const made = designWorld([discovery()]);
  await made.hand(F1, PAGES, LEAD);
  const on = async (page: keyof typeof PAGES, words: string, requestId?: string): Promise<DesignComment> =>
    (await made.comments.add(F1, { page, sha: shaOf(PAGES[page]), words }, OWNER, requestId)).comment;
  const all = async (caller: BoardCaller = OWNER) => (await made.comments.list(F1, caller)).comments;
  /** What a window that has just read shows as unsent on it. */
  const shown = async (number: number): Promise<DesignUnsent | null> => {
    const last = (await all()).find(each => each.number === number)?.says.at(-1);
    return last === undefined || last.sent ? null : { words: last.words, at: last.at };
  };
  const write = async (number: number, words: string, caller: BoardCaller = OWNER) =>
    await made.comments.write(F1, number, { words, unsent: await shown(number) }, caller);
  const drop = async (number: number, caller: BoardCaller = OWNER) =>
    await made.comments.drop(F1, number, (await shown(number)) ?? NOTHING, caller);
  const states = async () => (await all()).map(each => each.state);
  return { ...made, on, all, states, shown, write, drop };
};

describe('what the owner writes', () => {
  test('waits: no ferret is told and none sees it, until all go together as one message', async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.on('start', 'say who waters');
    const before = w.task(F1).history.length;
    expect([w.told, await w.all(LEAD)]).toEqual([[], []]);
    expect(await w.states()).toEqual(['draft', 'draft']);
    expect(await w.comments.send(F1, OWNER)).toEqual({ sent: 2 });
    expect(w.told.map(({ verb, version, comments }) => [verb, version, comments?.map(each => each.number)])).toEqual([
      ['comments', 1, [1, 2]],
    ]);
    expect((await w.all(LEAD)).map(each => each.says[0]?.words)).toEqual(['twice in summer', 'say who waters']);
    expect(await w.states()).toEqual(['open', 'open']);
    // The task moved, so a page that shows it reads the comments again.
    expect(w.task(F1).history.length).toBe(before + 1);
    expect(await w.comments.send(F1, OWNER)).toEqual({ sent: 0 });
    expect(w.told).toHaveLength(1);
  });
  test('a line that could not be sent leaves them waiting, and the next press is the same message', async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    w.fail.told = new Error('no way to the ferret');
    await expect(w.comments.send(F1, OWNER)).rejects.toThrow('no way');
    expect(await w.states()).toEqual(['draft']);
    delete w.fail.told;
    await w.comments.send(F1, OWNER);
    expect(w.told[0]?.requestId).toMatch(/^[0-9a-f]{24}$/u);
    expect(await w.states()).toEqual(['open']);
  });
  test.each([
    ['waits', 'when it runs again'],
    ['noted', 'Nobody holds this task'],
  ] as const)('its ferret does not hear it now (%s): the answer says so', async (how, words) => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    w.heard.how = how;
    expect((await w.comments.send(F1, OWNER)).next).toContain(words);
  });
  test('the same request is one comment; a number a ferret has seen is not used again', async () => {
    const w = await world();
    expect((await w.on('rain', 'twice', 'r1')).number).toBe(1);
    expect((await w.on('rain', 'twice', 'r1')).number).toBe(1);
    expect(await w.all()).toHaveLength(1);
    await w.comments.send(F1, OWNER);
    expect((await w.drop(1)).comment?.state).toBe('open');
    expect((await w.on('rain', 'and more')).number).toBe(2);
    expect((await w.drop(2)).comment).toBeNull();
    expect(await w.all()).toHaveLength(1);
  });
  test('a design holds so many comments and no more; one that is dropped makes room', async () => {
    const w = await world();
    const first = await w.on('rain', 'twice');
    const full = Array.from({ length: MAX_DESIGN_COMMENTS }, (_, at) => ({ ...first, number: at + 1 }));
    w.designs.noted.set(F1, full);
    const no = await refusal(w.on('rain', 'one more'));
    expect([no.code, no.message.includes(`${String(MAX_DESIGN_COMMENTS)} comments`)]).toEqual(['invalid', true]);
    expect(await w.all()).toHaveLength(MAX_DESIGN_COMMENTS);
    await w.drop(1);
    expect((await w.on('rain', 'one more')).number).toBe(MAX_DESIGN_COMMENTS + 1);
  });
  test('changing what was not sent puts the new words in its place', async () => {
    const w = await world();
    await w.on('rain', 'twice');
    const { comment } = await w.write(1, 'three times');
    expect(comment?.says.map(say => say.words)).toEqual(['three times']);
    expect(comment?.state).toBe('draft');
  });
  test('it stands on a page as it was once, and nowhere else', async () => {
    const w = await world();
    const wrong = { page: 'rain', sha: shaOf(PAGES.start), words: 'x' };
    expect((await refusal(w.comments.add(F1, wrong, OWNER))).code).toBe('not-found');
    await w.hand(F1, { start: PAGES.start }, LEAD);
    expect((await w.on('rain', 'about the old page')).version).toBe(1);
  });
});

describe('answered and settled', () => {
  const sent = async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.comments.send(F1, OWNER);
    return w;
  };
  test('its ferret answers, the owner writes back, and only the owner settles', async () => {
    const w = await sent();
    const { comment } = await w.comments.answer(F1, 1, 'done on the page', LEAD);
    expect(comment).toMatchObject({ state: 'answered', says: [{ by: 'owner' }, { by: 'ferret', version: 1 }] });
    await w.comments.answer(F1, 1, 'done on the page', LEAD);
    expect((await w.all())[0]?.says).toHaveLength(2);
    await w.write(1, 'and in autumn');
    // Not sent yet: its ferret sees nothing of it, and the comment still counts as answered.
    expect((await w.all(LEAD))[0]?.says).toHaveLength(2);
    expect((await refusal(w.comments.settle(F1, 1, OWNER))).message).toContain('not sent yet');
    await w.comments.send(F1, OWNER);
    expect(await w.states()).toEqual(['open']);
    await w.comments.answer(F1, 1, 'autumn too', LEAD);
    expect((await w.comments.settle(F1, 1, OWNER)).comment.state).toBe('settled');
    expect((await w.comments.settle(F1, 1, OWNER)).comment.state).toBe('settled');
    expect((await refusal(w.comments.answer(F1, 1, 'more', LEAD))).message).toContain('settled');
    await w.write(1, 'I was wrong');
    await w.comments.send(F1, OWNER);
    expect(await w.states()).toEqual(['open']);
  });
  test('an answer that comes while the owner writes stands before those words', async () => {
    const w = await sent();
    await w.write(1, 'and in autumn');
    await w.comments.answer(F1, 1, 'done', LEAD);
    expect((await w.all())[0]?.says.map(say => [say.words, say.sent])).toEqual([
      ['twice in summer', true],
      ['done', true],
      ['and in autumn', false],
    ]);
  });
  test('nobody else: a ferret writes, sends and settles nothing, a stranger answers nothing, the owner does not answer', async () => {
    const w = await sent();
    for (const act of [
      w.comments.add(F1, { page: 'rain', sha: shaOf(PAGES.rain), words: 'x' }, LEAD),
      w.write(1, 'x', LEAD),
      w.drop(1, LEAD),
      w.comments.send(F1, LEAD),
      w.comments.settle(F1, 1, LEAD),
      w.comments.answer(F1, 1, 'x', STRANGER),
      w.comments.answer(F1, 1, 'x', OWNER),
    ])
      expect((await refusal(act)).code).toBe('forbidden');
    expect(await w.states()).toEqual(['open']);
  });
  test('a ferret does not hear of one that was not sent, and a number nobody has is said', async () => {
    const w = await sent();
    await w.on('start', 'secret for now');
    expect((await refusal(w.comments.answer(F1, 2, 'x', LEAD))).code).toBe('not-found');
    expect((await refusal(w.write(9, 'x'))).code).toBe('not-found');
  });
});

describe('two windows of the owner', () => {
  const answered = async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.comments.send(F1, OWNER);
    await w.comments.answer(F1, 1, 'done', LEAD);
    return w;
  };
  test('a long answer that waits at the desk is not wiped out by the phone, which does not show it', async () => {
    const w = await answered();
    const phone = await w.shown(1);
    await w.write(1, 'a long answer typed at the desk');
    const no = await w.comments.write(F1, 1, { words: 'ok', unsent: phone }, OWNER);
    expect(no.refused).toContain('nothing was changed');
    expect(no.comment?.says.at(-1)).toMatchObject({ words: 'a long answer typed at the desk', sent: false });
    expect((await w.all())[0]?.says.map(say => say.words)).toEqual([
      'twice in summer',
      'done',
      'a long answer typed at the desk',
    ]);
    // It has seen them now, and says so: this time it is the owner's own wish.
    expect((await w.write(1, 'ok')).refused).toBeUndefined();
    expect((await w.all())[0]?.says.at(-1)?.words).toBe('ok');
  });
  test('a number that belongs to another comment now: the older window changes nothing and takes nothing away', async () => {
    const w = await world();
    await w.on('rain', 'first');
    await w.on('rain', 'about the rain');
    const old = await w.shown(2);
    await w.drop(2);
    expect((await w.on('start', 'about the garden')).number).toBe(2);
    const written = await w.comments.write(F1, 2, { words: 'more about the rain', unsent: old }, OWNER);
    const dropped = await w.comments.drop(F1, 2, old ?? NOTHING, OWNER);
    for (const no of [written, dropped]) {
      expect(no.refused).toContain('another window');
      expect(no.comment).toMatchObject({ page: 'start', says: [{ words: 'about the garden' }] });
    }
    expect((await w.all()).map(each => each.says.at(-1)?.words)).toEqual(['first', 'about the garden']);
  });
  test('the same words written at another moment are other words: they may stand on another page', async () => {
    const w = await world();
    await w.on('rain', 'shorter');
    const old = { words: 'shorter', at: NOTHING.at };
    expect((await w.comments.write(F1, 1, { words: 'much shorter', unsent: old }, OWNER)).refused).toBeDefined();
    expect((await w.comments.drop(F1, 1, old, OWNER)).refused).toBeDefined();
    expect((await w.all())[0]?.says.at(-1)?.words).toBe('shorter');
  });
  test('what the other window sent meanwhile is neither changed nor said to be taken away', async () => {
    const w = await answered();
    await w.write(1, 'and in autumn');
    const old = await w.shown(1);
    await w.comments.send(F1, OWNER);
    const late = async () => [
      await w.comments.write(F1, 1, { words: 'and in May', unsent: old }, OWNER),
      await w.comments.drop(F1, 1, old ?? NOTHING, OWNER),
    ];
    const open = await late();
    expect(open.map(no => no.refused?.includes('sent'))).toEqual([true, true]);
    expect(open.map(no => no.comment?.state)).toEqual(['open', 'open']);
    expect((await w.all())[0]?.says).toHaveLength(3);
    // Its ferret answered since: the words were read all the same.
    await w.comments.answer(F1, 1, 'autumn too', LEAD);
    const read = await late();
    expect(read.map(no => no.refused?.includes('sent'))).toEqual([true, true]);
    expect((await w.all())[0]?.says).toHaveLength(4);
  });
  test('a request that came twice is done, not refused', async () => {
    const w = await answered();
    const first = { words: 'and in autumn', unsent: null };
    const { comment } = await w.comments.write(F1, 1, first, OWNER);
    expect(await w.comments.write(F1, 1, first, OWNER)).toEqual({ comment });
    const waits = (await w.shown(1)) ?? NOTHING;
    await w.comments.drop(F1, 1, waits, OWNER);
    const again = await w.comments.drop(F1, 1, waits, OWNER);
    expect([again.refused, again.comment?.says.length]).toEqual([undefined, 2]);
  });
});

describe('how much is kept', () => {
  const LONG = 'x'.repeat(20_000);
  test('a comment that is full takes no more words, from nobody, and stays as it is', async () => {
    const w = await world();
    await w.on('rain', LONG);
    await w.comments.send(F1, OWNER);
    for (let at = 0; at < 12; at += 1) await w.comments.answer(F1, 1, `${String(at)}${LONG.slice(3)}`, LEAD);
    expect((await refusal(w.comments.answer(F1, 1, LONG, LEAD))).message).toStartWith('comment 1 is full');
    expect((await refusal(w.write(1, LONG))).message).toStartWith('comment 1 is full');
    expect((await w.all())[0]?.says).toHaveLength(13);
    await w.on('rain', 'a new one has its own room');
    expect((await w.comments.settle(F1, 1, OWNER)).comment.state).toBe('settled');
  });
  test('a hundred short messages are the most, too', async () => {
    const w = await world();
    await w.on('rain', 'when');
    await w.comments.send(F1, OWNER);
    for (let at = 1; at < 100; at += 1) await w.comments.answer(F1, 1, `at ${String(at)}`, LEAD);
    expect((await refusal(w.comments.answer(F1, 1, 'once more', LEAD))).message).toContain('100 messages');
  });
  test('all comments of a design together have an end, and the yes still goes through', async () => {
    const w = await world();
    const first = await w.on('rain', 'when');
    const say = { by: 'owner' as const, words: LONG, at: first.says[0]?.at ?? '', sent: true };
    const large = Array.from({ length: 18 }, (_, at) => ({
      ...first,
      number: at + 2,
      says: Array.from({ length: at === 0 ? 4 : 12 }, () => say),
      state: 'open' as const,
    }));
    w.designs.noted.set(F1, [first, ...large]);
    expect((await refusal(w.on('rain', LONG))).message).toContain('4 MB in all');
    await w.service.approve(F1, { version: 1 }, OWNER);
    expect(w.told.at(-1)).toMatchObject({ verb: 'approve', comments: [{ number: 1 }], open: 18 });
  });
});

describe('with the owner’s answer and with a new version', () => {
  test('comments that cannot be read refuse the press before anything is written; a new version is kept all the same', async () => {
    const w = await world();
    const read = w.designs.comments.bind(w.designs);
    w.designs.comments = async () => await Promise.reject(new Error('not readable'));
    for (const press of [
      async () => await w.service.approve(F1, { version: 1 }, OWNER),
      async () => await w.service.change(F1, 1, 'less', OWNER, 'a1'),
    ])
      expect(await press().then(() => 'taken', String)).toContain('not readable');
    expect((await w.view(F1, OWNER)).state).toBe('waits');
    await w.hand(F1, { start: PAGES.start }, LEAD);
    expect((await w.view(F1, OWNER)).version).toBe(2);
    expect(w.warned.join()).toContain('not settled: not readable');
    w.designs.comments = read;
  });
  test('"Change it" takes along what waits, in its own message', async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.service.change(F1, 1, 'nearly', OWNER, 'a1');
    expect(w.told.map(event => [event.verb, event.words, event.comments?.length])).toEqual([['change', 'nearly', 1]]);
    expect(await w.states()).toEqual(['open']);
  });
  test('Approve too, and it settles what was answered; an open one stays open', async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.on('start', 'say who waters');
    await w.comments.send(F1, OWNER);
    await w.comments.answer(F1, 1, 'done', LEAD);
    await w.on('start', 'a last word');
    await w.service.approve(F1, { version: 1 }, OWNER);
    expect(w.told.at(-1)).toMatchObject({ verb: 'approve', comments: [{ number: 3 }], open: 1 });
    expect(await w.states()).toEqual(['settled', 'open', 'open']);
  });
  test('a page that is gone takes its comments with it, but not what the owner did not send yet', async () => {
    const w = await world();
    await w.on('rain', 'twice in summer');
    await w.comments.send(F1, OWNER);
    await w.on('rain', 'not sent');
    await w.hand(F1, { start: PAGES.start }, LEAD, { draft: true });
    expect(await w.states()).toEqual(['open', 'draft']);
    await w.hand(F1, { start: PAGES.start }, LEAD);
    expect(await w.states()).toEqual(['settled', 'draft']);
  });
});

describe('the message', () => {
  const comment = (number: number, words: string, quote?: string): DesignComment => ({
    number,
    page: 'rain',
    sha: 'a'.repeat(64),
    version: 1,
    ...(quote === undefined ? {} : { quote }),
    says: [{ by: 'owner', words, at: '2026-12-28T10:00:00.000Z', sent: false }],
    state: 'draft',
  });
  test('names each with its page and the marked words, and how to answer', () => {
    const lines = commentLines('C12', [comment(3, 'twice in summer', 'once\na day'), comment(4, 'who?')], 4_000);
    expect(lines).toContain('3. &C12/rain, at “once a day”: twice in summer');
    expect(lines).toContain('4. &C12/rain: who?');
    expect(lines).toContain('fy task comments C12 --answer 3 "');
    expect(lines).not.toContain('Read them whole');
  });
  test('stays short with many and long ones, and says where the rest is', () => {
    const many = Array.from({ length: 40 }, (_, at) => comment(at + 1, 'x'.repeat(2_000)));
    const lines = commentLines('C12', many, 3_600);
    expect(lines.length).toBeLessThanOrEqual(3_600);
    expect(lines).toMatch(/and \d+ more/u);
    expect(lines).toContain('Read them whole: fy task comments C12');
  });
  test('a long one ends at a word; one that fits keeps its line breaks', () => {
    const long = commentLines('C12', [comment(1, 'water '.repeat(400), 'garden '.repeat(60))], 4_000);
    expect(long).toMatch(/garden…”: /u);
    expect(long).toMatch(/water…\n/u);
    expect(commentLines('C12', [comment(1, 'first\n\nsecond')], 4_000)).toContain('first\n\nsecond');
  });
  test('comes alone, or behind the owner’s answer', () => {
    const task = discovery();
    const comments = [comment(1, 'twice')];
    expect(designLine({ verb: 'comments', task, version: 2, comments })).toStartWith(
      'The owner wrote a comment on the design of &F1 (version 2).',
    );
    const changed = designLine({ verb: 'change', task, version: 2, words: 'nearly', comments });
    expect(changed).toContain('nearly. Find out what that needs');
    expect(changed).toContain('They wrote a comment on its pages.\n1. &F1/rain: twice');
    // However much the owner wrote, the line can still wait for a ferret that does not run.
    const long = designLine({
      verb: 'change',
      task,
      version: 2,
      words: 'x'.repeat(3_300),
      comments: [comment(1, 'y'.repeat(900))],
    });
    expect(long.length).toBeLessThanOrEqual(4_000);
    expect(long).toContain('Read them whole: fy task comments F1');
    expect(designLine({ verb: 'approve', task, version: 2, comments: [], open: 2 })).toEndWith(
      '2 comments they sent before still wait for your answer: fy task comments F1',
    );
  });
});
