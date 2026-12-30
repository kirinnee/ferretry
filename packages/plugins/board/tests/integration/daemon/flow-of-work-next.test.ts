import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TriageRecord } from '../../../contract/index.ts';
import { onHisLeave } from '../../../daemon/lib/work/his-yes.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { clarity, triage } from '../../unit/work/fixtures.ts';
import {
  closeHome,
  openHome,
  commandIn,
  DISCOVERY,
  flowOf,
  inHome,
  okay,
  plan,
  refused,
  typed,
  types,
  world,
  type Stored,
  type Told,
  type World,
} from './flow-world.ts';

/** THE FLOW OF WORK, its second half: what ends a Discovery, the next tasks, and what was at work before (the first half: flow-of-work.test.ts). */
setDefaultTimeout(60_000);
beforeAll(openHome);
afterAll(closeHome);

const TWO = [
  { kind: 'make', title: 'Earlier water start', change: 'the water starts at six and not at nine' },
  { kind: 'watch', title: 'Water time stays early', change: 'looks each morning when the water came' },
];
const SAID = { answer: 'The clock stands three hours behind.', next: TWO };
const titles = (tasks: readonly Stored[]): readonly string[] => tasks.map(task => task.title).toSorted();

const PAGE = '# The garden\n\nHow it shall be.\n';
const PAGE_SHA = createHash('sha256').update(PAGE).digest('hex');
/** Hands over a design of one page, which then waits for the owner's yes. */
const design = async (w: World, id: string) => {
  okay(await w.send('ferret:f1', `/${id}/design/parts/${PAGE_SHA}`, { kind: 'page', text: PAGE }, 'PUT'));
  const pages = [{ id: 'start', title: 'start', sha: PAGE_SHA, bytes: PAGE.length }];
  okay(await w.send('ferret:f1', `/${id}/design`, { content: { pages, pictures: [] } }, 'PUT'));
};
const saysYes = async (w: World, id: string, choice = 'approve'): Promise<void> => {
  const ask = w.openAsks().find(each => each.raiseKey === `board.design:${id}:v1`);
  if (ask === undefined) throw new Error('the design is not in front of the owner');
  await w.ownerAnswer(ask.id, choice, undefined, 'host', undefined, ask.version);
  const answer = w.asks.answers.filter(each => each.ask === ask.id).at(-1);
  w.host.emit(AskAnsweredV2, { ask: ask.id as never, answerId: answer?.answerId as never, raiser: 'board' });
  await w.host.settle();
};

describe('5. a wish with something unknown is a Discovery, and its end makes the next tasks', () => {
  const unknown = {
    clarity: clarity({ noBlockingUnknowns: false }),
    assumptions: [{ text: 'which clock counts', blocking: true }],
    discovery: ['investigation'],
  } satisfies Partial<TriageRecord>;

  test('a make, an act and a watch with a blocking unknown are refused with the command that makes them a Discovery', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The water shall come earlier');
    for (const kind of ['make', 'act', 'watch'] as const) {
      const said = refused(await w.triages(id, { kind, ...unknown }));
      expect(said).toContain(`&${id} has something unknown that blocks it, so it is a Discovery first`);
      expect(said).toContain(`fy task triage ${id} --kind discovery --size `);
      expect(await w.flow(id)).toMatchObject({ stage: 'triage' });
      expect((await w.flow(id)).triage).toBeUndefined();
    }
    expect(await w.everything()).toHaveLength(1);
    await w.host.stop();
  });

  test('typed: refused, triaged as printed, answered with two next tasks, and the same line again makes no more', async () => {
    const w = await world();
    const id = await w.wish('Garden water', 'The water shall come earlier');
    const first = await types(w, `fy task triage ${id} --kind make --size small --risk low --no noBlockingUnknowns`);
    expect(first.code).not.toBe(0);
    await typed(w, commandIn(first.err, DISCOVERY));
    expect(await w.flow(id)).toMatchObject({ kind: 'find-out', stage: 'work' });
    const line = [
      `fy task answer ${id} --text "The clock stands three hours behind."`,
      ...TWO.map(each => `--next "${each.kind} | ${each.title} | ${each.change}"`),
    ].join(' ');
    await typed(w, line);
    const after = await w.flow(id);
    expect(after).toMatchObject({ stage: 'done', answer: { text: 'The clock stands three hours behind.', by: 'f1' } });
    expect(after.next).toHaveLength(2);
    await typed(w, line);
    expect((await w.flow(id)).next).toEqual(after.next as string[]);
    expect(await w.everything()).toHaveLength(3);
    await w.host.stop();
  });

  test('the same from a file', async () => {
    const w = await world();
    const id = await w.discovery();
    const file = inHome('answer.yaml');
    const next = TWO.flatMap(each => [
      `  - kind: ${each.kind}`,
      `    title: ${each.title}`,
      `    change: ${each.change}`,
    ]);
    await writeFile(
      file,
      ['answer: |', '  The clock stands', '  three hours behind.', 'next:', ...next, ''].join('\n'),
    );
    await typed(w, `fy task answer ${id} --file ${file}`);
    const flow = await w.flow(id);
    expect(flow.answer?.text.trim()).toBe('The clock stands\nthree hours behind.');
    expect(flow.next).toHaveLength(2);
    await w.host.stop();
  });

  test('a next task is new, untriaged, and the owner’s by the wish: his words, public, no parent, what it changes', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    const wish = await w.get(id);
    const next = await Promise.all(((await w.flow(id)).next ?? []).map(w.get));
    expect(next.map(task => task?.title)).toEqual(TWO.map(each => each.title));
    for (const [at, task] of next.entries()) {
      expect(task).toMatchObject({ parent: null, owner: 'f1', visibility: 'public', ask: wish?.ask as never });
      expect(task?.askedBy).toBe('person');
      expect(flowOf(task)).toMatchObject({
        stage: 'triage',
        origin: { kind: 'discovery', of: id, change: TWO[at]?.change ?? '' },
      });
      expect(flowOf(task).triage).toBeUndefined();
      // A helper that takes it is sent to its lead for the triage; its lead hands it over, and it stays in Triage.
      expect(refused(await w.send('ferret:h1', `/${task?.id ?? ''}`, { action: 'claim' }))).toContain(
        `&${task?.id ?? ''} is not triaged yet: ask your lead to triage it`,
      );
      expect(await w.admits({ by: 'ferret', parent: 'f1', card: task?.id ?? '' })).toEqual({ allow: true });
      expect((await w.flow(task?.id ?? '')).stage).toBe('triage');
      // Its lead's move goes through too, says that nobody triaged it, and approves nothing.
      const moved = await w.stage(task?.id ?? '', 'work');
      expect(moved.status).toBe(200);
      expect(moved.body).toContain('Moved without a triage');
      expect(flowOf(await w.get(task?.id ?? '')).spec?.approved).toBeUndefined();
    }
    await w.host.stop();
  });

  test('the database fails at any write of the answer: all of it is stored or nothing, and the same answer again makes it whole', async () => {
    let tries = 0;
    for (let failsAt = 1, failed = true; failed && failsAt < 20; failsAt += 1) {
      const w = await world();
      const id = await w.discovery();
      let writes = 0;
      failed = false;
      w.refuseWrites(() => {
        writes += 1;
        failed ||= writes >= failsAt;
        return writes >= failsAt;
      });
      await w.answers(id, SAID).catch(() => undefined);
      w.refuseWrites(null);
      await w.host.restart();
      const half = await w.flow(id);
      const made = (await w.everything()).filter(task => task.id !== id);
      const whole = half.stage === 'done';
      expect({ failsAt, made: made.length, next: half.next?.length ?? 0, answer: half.answer !== undefined }).toEqual({
        ...{ failsAt, made: whole ? 2 : 0, next: whole ? 2 : 0, answer: whole },
      });
      okay(await w.answers(id, SAID));
      expect((await w.flow(id)).stage).toBe('done');
      expect(titles((await w.everything()).filter(task => task.id !== id))).toEqual(TWO.map(each => each.title));
      tries += 1;
      await w.host.stop();
    }
    expect(tries).toBeGreaterThan(1);
  });

  test('the daemon stops right after the write, before it answers: the same answer again makes no second set', async () => {
    const w = await world();
    const id = await w.discovery();
    w.failReadsAfterNextCommit();
    await w.answers(id, SAID).catch(() => undefined);
    w.restoreReads();
    await w.host.restart();
    const half = await w.flow(id);
    expect(half.next?.length ?? 0).toBe(half.stage === 'done' ? 2 : 0);
    okay(await w.answers(id, SAID));
    okay(await w.answers(id, SAID));
    expect(await w.everything()).toHaveLength(3);
    await w.host.stop();
  });

  test('a better answer takes the place of the old one, and a new next task is added', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    const third = { kind: 'act', title: 'Set the clock', change: 'the clock shows the right hour' };
    okay(await w.answers(id, { answer: 'It is the summer time.', next: [TWO[0], third] }));
    const flow = await w.flow(id);
    expect(flow.answer?.text).toBe('It is the summer time.');
    expect(flow.next).toHaveLength(3);
    expect(JSON.stringify((await w.get(id))?.history)).toContain(SAID.answer);
    await w.host.stop();
  });

  test('a next task of the same title is the one that is there: its first line stands', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, { answer: SAID.answer, next: [TWO[0]] }));
    okay(await w.answers(id, { answer: SAID.answer, next: [{ ...TWO[0], change: 'the water starts at five' }] }));
    const next = (await w.flow(id)).next ?? [];
    expect(next).toHaveLength(1);
    expect((await w.flow(next[0] ?? '')).origin?.change).toBe(TWO[0]?.change ?? '');
    expect(await w.everything()).toHaveLength(2);
    await w.host.stop();
  });

  test('refused with nothing written: untriaged, parked, dropped, a make, by a helper, too long, too many', async () => {
    const w = await world();
    const parked = await w.discovery('Parked look');
    okay(await w.stage(parked, 'parked'));
    const dropped = await w.discovery('Dropped look');
    okay(await w.send('ferret:f1', `/${dropped}`, { action: 'drop', reason: 'not needed' }));
    const make = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(make, { size: 'tiny' }));
    const open = await w.discovery('Open look');
    const untriaged = await w.wish('New look', 'Why is it late?');
    const before = await w.everything();
    const many = Array.from({ length: 21 }, (_, at) => ({ ...TWO[0], title: `Water start ${String(at)}` }));
    for (const [what, id, body, who] of [
      ['untriaged', untriaged, SAID, 'ferret:f1'],
      ['parked', parked, SAID, 'ferret:f1'],
      ['dropped', dropped, SAID, 'ferret:f1'],
      ['a make', make, SAID, 'ferret:f1'],
      ['by a helper', open, SAID, 'ferret:h1'],
      ['too long', open, { answer: 'a'.repeat(12_001) }, 'ferret:f1'],
      ['too many', open, { answer: SAID.answer, next: many }, 'ferret:f1'],
    ] as const) {
      const { status } = await w.answers(id, body, who);
      expect({ what, refused: status >= 400 && status < 500 }).toEqual({ what, refused: true });
      expect({ what, stored: await w.everything() }).toEqual({ what, stored: before });
    }
    await w.host.stop();
  });

  test('one with a pull request changed something: its lead’s answer and move end it all the same, and a done signal does not', async () => {
    const w = await world();
    const withPr = async (): Promise<string> => {
      const id = await w.discovery();
      okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
      okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
      return id;
    };
    const answered = await withPr();
    okay(await w.answers(answered, SAID));
    expect((await w.flow(answered)).stage).toBe('done');
    expect((await w.flow(answered)).next).toHaveLength(2);
    expect(flowOf(await w.get(answered)).spec?.approved).toBeUndefined();
    const moved = await withPr();
    const ended = await w.stage(moved, 'done');
    expect(ended.status).toBe(200);
    expect((await w.flow(moved)).stage).toBe('done');
    const signalled = await withPr();
    const before = (await w.everything()).length;
    await w.done('f1', 'the clock is late');
    expect((await w.flow(signalled)).stage).not.toBe('done');
    expect(await w.everything()).toHaveLength(before);
    await w.host.stop();
  });

  test('a done with words ends a Discovery that has no answer: the words are the answer', async () => {
    const w = await world();
    const [byStage, bySignal] = [await w.discovery('First look'), await w.discovery('Second look')];
    okay(await w.stage(byStage, 'done', 'ferret:f1', { reason: 'the clock is late' }));
    expect(await w.flow(byStage)).toMatchObject({ stage: 'done', answer: { text: 'the clock is late' } });
    okay(await w.send('ferret:f1', `/${bySignal}`, { action: 'focus' }));
    await w.done('f1', 'the pump is late');
    expect(await w.flow(bySignal)).toMatchObject({ stage: 'done', answer: { text: 'the pump is late' } });
    await w.host.stop();
  });

  test('a done of a ferret that does not hold it ends no Discovery; its lead’s with no words does, and the story says so', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    await w.done('h1', 'my part is read');
    expect((await w.flow(id)).stage).toBe('work');
    await w.observe('ferret.done', { ferret: 'f1' });
    await w.host.settle();
    expect((await w.flow(id)).stage).toBe('done');
    expect((await w.flow(id)).answer).toBeUndefined();
    expect(JSON.stringify((await w.get(id))?.history)).toContain('moved without a word on what it found');
    await w.host.stop();
  });

  test('a Discovery of any size goes to work at once, with no plan and no yes', async () => {
    const w = await world();
    const id = await w.discovery('Garden water times', 'Why is it late?', { size: 'large', ...unknown });
    expect(await w.get(id)).toMatchObject({ laneId: 'doing', work: { stage: 'work' } });
    expect(w.openAsks()).toEqual([]);
    await w.host.stop();
  });
});

describe('something unknown on the way', () => {
  test('typed: a Discovery under the task, at work, and the task waits for it where it stands', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    const said = await typed(w, `fy task unknown ${id} "Which green does the old gate have?"`);
    const [question = ''] = (await w.flow(id)).asks ?? [];
    expect(said).toContain(`fy task answer ${question}`);
    expect(await w.get(question)).toMatchObject({ parent: { id }, visibility: 'private', assignee: 'f1' });
    expect(await w.flow(question)).toMatchObject({ kind: 'find-out', stage: 'work' });
    expect((await w.flow(id)).stage).toBe('work');
    expect((await w.get(id))?.dependsOn.map(each => each.task.id)).toContain(question);
    await w.host.stop();
  });

  test('a sub-task of an untriaged next task is no part of the task above that one', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Which green does the old gate have?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    const next = [{ kind: 'act', title: 'Old key goes', change: 'delete the old key' }];
    okay(await w.answers(question, { answer: 'Two greens.', next }));
    const [between = ''] = (await w.flow(question)).next ?? [];
    const under = await w.own('Find the key', 'Find the key', { parent: { id: between } });
    // A helper is told which one has to be triaged: the task between, not the one at the top.
    expect(refused(await w.send('ferret:h1', `/${under}`, { action: 'claim' }))).toContain(`&${between} `);
    expect(await w.admits({ by: 'ferret', parent: 'f1', card: under })).toEqual({ allow: true });
    expect((await w.flow(under)).stage).toBe('triage');
    const moved = await w.stage(under, 'work');
    expect(moved.status).toBe(200);
    expect(moved.body).toContain('Moved without a triage');
    expect(flowOf(await w.get(under)).spec?.approved).toBeUndefined();
    await w.host.stop();
  });

  test('a next task of it is never a part of the task above: it is triaged itself before work', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Which green does the old gate have?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    okay(await w.answers(question, { answer: 'Two greens.', next: [TWO[0]] }));
    const [next = ''] = (await w.flow(question)).next ?? [];
    expect(refused(await w.send('ferret:h1', `/${next}`, { action: 'claim' }))).toContain(
      `&${next} is not triaged yet: ask your lead to triage it`,
    );
    expect(await w.admits({ by: 'ferret', parent: 'f1', card: next })).toEqual({ allow: true });
    expect(await w.flow(next)).toMatchObject({ stage: 'triage', origin: { kind: 'discovery', of: question } });
    await w.host.stop();
  });
});

describe('what an unknown brings to the task above it', () => {
  test('a tiny make or act whose question finds one of the four is not tiny any more', async () => {
    const w = await world();
    for (const kind of ['make', 'act'] as const) {
      const id = await w.own('Tidy up', 'Tidy up the shed list');
      okay(await w.triages(id, { kind, size: 'tiny' }));
      okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'What stands in the way?' }));
      const [question = ''] = (await w.flow(id)).asks ?? [];
      okay(await w.answers(question, { answer: 'We must delete the old accounts table.' }));
      expect({ kind, atWork: (await w.flow(id)).stage === 'work' }).toEqual({ kind, atWork: false });
      const moved = await w.stage(id, 'work');
      expect({ kind, status: moved.status }).toEqual({ kind, status: 200 });
      expect(moved.body).toContain('Moved without a plan the owner said yes to');
      expect(flowOf(await w.get(id)).spec?.approved).toBeUndefined();
      expect(await w.heard('f1')).toContain(`&${id}`);
    }
    await w.host.stop();
  });

  test('a next task takes the higher risk of the question and the task above, with the tags of both', async () => {
    const w = await world();
    const id = await w.own('Garden list', 'The list is slow');
    await w.change(id, { stage: 'work', triage: triage({ size: 'large', risk: { level: 'high', tags: ['data'] } }) });
    okay(await w.send('ferret:f1', `/${id}/unknown`, { question: 'Who reads it?' }));
    const [question = ''] = (await w.flow(id)).asks ?? [];
    okay(await w.answers(question, { answer: 'Two do.', next: [TWO[0]] }));
    const [next = ''] = (await w.flow(question)).next ?? [];
    expect((await w.flow(next)).origin?.risk).toEqual({ level: 'high', tags: ['data'] });
    await w.host.stop();
  });

  test('a ninth question of one task is refused and makes nothing', async () => {
    const w = await world();
    const id = await w.own('Gate paint', 'Paint the gate green');
    okay(await w.triages(id, { size: 'tiny' }));
    for (let at = 1; at <= 8; at += 1)
      okay(await w.send('ferret:f1', `/${id}/unknown`, { question: `Which green is it, number ${String(at)}?` }));
    refused(await w.send('ferret:f1', `/${id}/unknown`, { question: 'And which red?' }));
    expect(await w.everything()).toHaveLength(9);
    await w.host.stop();
  });
});

describe('6. a next task keeps what the wish said', () => {
  const risky = async (w: World) => {
    const wish = await w.discovery('Garden list', 'Make the garden list faster', {
      risk: { level: 'high', tags: ['data'] },
    });
    const other = { kind: 'make', title: 'Shorter garden list', change: 'the list shows ten beds and not all' };
    okay(await w.answers(wish, { answer: 'It reads all of it.', next: [TWO[0], other] }));
    const [next = '', second = ''] = (await w.flow(wish)).next ?? [];
    return { wish, next, second };
  };

  test('typed: a smaller risk, or the same without its tag, is refused until --less-risk says why; the same risk with it goes', async () => {
    const w = await world();
    const { next, second } = await risky(w);
    okay(await w.triages(second, { risk: { level: 'high', tags: ['data'] } }));
    expect((await w.flow(next)).origin?.risk).toEqual({ level: 'high', tags: ['data'] });
    const line = `fy task triage ${next} --kind make --size tiny --risk low`;
    const said = await types(w, line);
    expect(said.code).not.toBe(0);
    expect(said.err).toContain('--less-risk');
    expect((await w.flow(next)).triage).toBeUndefined();
    expect(refused(await w.triages(next, { risk: { level: 'high', tags: [] } }))).toContain('--less-risk');
    await typed(w, `${line} --less-risk "it only moves the start"`);
    const after = await w.flow(next);
    expect(after.triage?.risk).toMatchObject({ level: 'low' });
    expect(JSON.stringify(await w.get(next))).toContain('it only moves the start');
    await w.host.stop();
  });

  test('the owner\'s "just do it" is no leave for a next task that was made after it, and one said since then is', async () => {
    const w = await world();
    const words = 'Make the garden list faster. Just do it, no plan.';
    const wish = await w.discovery('Garden list', words);
    const say = async () => {
      await w.host.clock.advance(1_000);
      await w.talk.send(ferretId('f1'), { kind: 'owner' }, { message: words });
      await w.host.clock.advance(1_000);
    };
    await say();
    okay(await w.answers(wish, { answer: 'It reads all of it.', next: [TWO[0]] }));
    const [next = ''] = (await w.flow(wish)).next ?? [];
    okay(await w.triages(next));
    const begin = async () =>
      await w.stage(next, 'work', 'ferret:f1', { reason: 'the owner said: "just do it, no plan"' });
    const standing = (await w.flow(next)).stage;
    expect(standing).not.toBe('work');
    const first = await begin();
    expect(first.status).toBe(200);
    expect(first.body).toContain('what the reason quotes was not found');
    expect(flowOf(await w.get(next)).spec?.approved).toBeUndefined();
    expect(onHisLeave((await w.get(next)) as never)).toBe(false);
    await w.change(next, { stage: standing });
    await say();
    const second = await begin();
    expect(second.status).toBe(200);
    expect((JSON.parse(second.body) as { next?: string }).next ?? '').not.toContain(
      'what the reason quotes was not found',
    );
    expect((await w.flow(next)).stage).toBe('work');
    expect(onHisLeave((await w.get(next)) as never)).toBe(true);
    await w.host.stop();
  });

  test('who asked is the wish’s own record: no word from outside makes a ferret’s Discovery the owner’s', async () => {
    const w = await world();
    const id = await w.own('Garden list', 'The list is slow');
    okay(await w.triages(id, { kind: 'find-out' }));
    const claims = [
      { ask: { text: 'Do it all', source: 'owner' } },
      { askedBy: 'person' },
      { visibility: 'public' },
      { origin: { kind: 'part', of: id } },
      { quick: true },
      { owner: 'f2' },
    ];
    for (const extra of claims) {
      await w.answers(id, { answer: 'It reads all of it.', next: [{ ...TWO[0], ...extra }] });
      await w.answers(id, { answer: 'It reads all of it.', next: [TWO[0]], ...extra });
    }
    okay(await w.answers(id, { answer: 'It reads all of it.', next: [TWO[0]] }));
    const made = (await w.everything()).filter(task => task.id !== id);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ owner: 'f1', visibility: 'private' });
    expect(made[0]?.askedBy ?? 'agent').toBe('agent');
    expect(made[0]?.ask.text).toBe('The list is slow');
    expect(flowOf(made[0])).toMatchObject({ stage: 'triage', origin: { kind: 'discovery', of: id } });
    await w.host.stop();
  });

  test('a plan of the owner’s next task still asks for his yes: its lead’s move says that it is missing, and approves nothing', async () => {
    const w = await world();
    const wish = await w.discovery();
    okay(await w.answers(wish, SAID));
    const [next = ''] = (await w.flow(wish)).next ?? [];
    const record = triage({ size: 'medium' });
    okay(await w.triages(next, { size: 'medium' }));
    await w.stage(next, 'spec');
    okay(await w.send('ferret:f1', `/${next}/spec`, { markdown: plan(record) }, 'PUT'));
    const moved = await w.stage(next, 'work');
    expect(moved.status).toBe(200);
    expect(moved.body).toContain('Moved without the owner’s yes to its plan');
    expect((await w.flow(next)).spec?.approved ?? null).toBeNull();
    await w.host.stop();
  });
});

describe('7. a design that waits holds the next tasks', () => {
  test('its lead’s answer goes through while it waits and makes the next tasks, a done signal does not end it, and the yes of the owner is still his', async () => {
    const w = await world();
    const answered = await w.discovery();
    await design(w, answered);
    okay(await w.answers(answered, SAID));
    expect((await w.flow(answered)).stage).toBe('done');
    expect((await w.flow(answered)).next).toHaveLength(2);
    expect(await w.everything()).toHaveLength(3);
    // Done, and the question stands: the task says that its design waits, and his yes still counts.
    const waits = async () => ((await w.view(answered)).worldBlocks ?? []).filter(each => each.freedAt === undefined);
    expect(await waits()).toMatchObject([{ freedBy: 'design-approval' }]);
    await saysYes(w, answered);
    expect(await waits()).toEqual([]);
    expect((await w.flow(answered)).stage).toBe('done');
    // "Not now" on a done task moves nothing and leaves nothing that waits.
    const later = await w.discovery('Water times, later');
    await design(w, later);
    okay(await w.answers(later, { answer: 'It is as it shall be.' }));
    await saysYes(w, later, 'not-now');
    expect((await w.flow(later)).stage).toBe('done');
    expect(((await w.view(later)).worldBlocks ?? []).filter(each => each.freedAt === undefined)).toEqual([]);
    expect(w.openAsks().some(each => each.raiseKey === `board.design:${later}:v1`)).toBe(false);
    const signalled = await w.discovery('Water times, again');
    await design(w, signalled);
    okay(await w.send('ferret:f1', `/${signalled}`, { action: 'focus' }));
    await w.done('f1', 'the clock is late');
    expect(await w.everything()).toHaveLength(5);
    expect((await w.flow(signalled)).stage).toBe('work');
    expect((await w.flow(signalled)).answer).toBeUndefined();
    await saysYes(w, signalled);
    expect((await w.flow(signalled)).stage).toBe('done');
    await w.host.stop();
  });
});

describe('8. a wish goes on while a next task is open', () => {
  test('it says how many are open, a dropped or finished one is not, and with no next task it says nothing', async () => {
    const w = await world();
    const id = await w.discovery();
    okay(await w.answers(id, SAID));
    expect((await w.view(id)).goesOn).toEqual({ open: 2, total: 2 });
    const alone = await w.discovery('Alone');
    okay(await w.answers(alone, { answer: 'It is as it shall be.' }));
    expect((await w.view(alone)).goesOn).toBeUndefined();
    const [first = '', second = ''] = (await w.flow(id)).next ?? [];
    okay(await w.send('ferret:f1', `/${first}`, { action: 'drop', reason: 'the clock is set' }));
    expect((await w.view(id)).goesOn).toEqual({ open: 1, total: 2 });
    await w.change(second, { stage: 'done', triage: triage({ kind: 'watch' }) }, { laneId: 'done' });
    expect((await w.view(id)).goesOn).toEqual({ open: 0, total: 2 });
    await w.host.stop();
  });
});

describe('9. an emergency goes first', () => {
  test('a make with a blocking unknown is not sent to a Discovery: what stops the harm is made at once', async () => {
    const w = await world();
    const id = await w.wish('Water everywhere', 'The cellar is under water');
    const triaged = await w.triages(id, {
      emergency: true,
      clarity: clarity({ noBlockingUnknowns: false }),
      discovery: ['investigation'],
      assumptions: [{ text: 'where it comes from', blocking: true }],
      risk: { level: 'high', tags: ['prod'] },
    });
    okay(triaged);
    const { route, made } = triaged.json<{ route: string; made: { id: string }[] }>();
    expect({ route, made: made.length }).toEqual({ route: 'mitigate-first', made: 1 });
    expect(await w.flow(made[0]?.id ?? '')).toMatchObject({ kind: 'act', origin: { kind: 'mitigation', of: id } });
    await w.host.stop();
  });
});

describe('a Watch', () => {
  test('triaged tiny, it does not end by its ferret’s done', async () => {
    const w = await world();
    const id = await w.own('Water time stays early', 'Look each morning when the water came');
    okay(await w.triages(id, { kind: 'watch', size: 'tiny' }));
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    const { stage } = await w.flow(id);
    await w.done('f1', 'it came at six');
    expect((await w.flow(id)).stage).toBe(stage);
    await w.host.stop();
  });
});

describe('10. what was at work before the update goes on', () => {
  const QUICK = { stage: 'work', triage: triage({ size: 'tiny', quick: true }) };
  const old = async (w: World, work: Record<string, unknown>) => {
    const id = await w.own('Gate paint', 'Paint the gate green');
    await w.change(id, { kind: 'make', ...work }, { laneId: 'doing' });
    okay(await w.send('ferret:f1', `/${id}`, { action: 'focus' }));
    return id;
  };

  test('with the quick mark or with no record at all: parked or stalled, and back to work', async () => {
    const w = await world();
    for (const [name, work] of [
      ['with the quick mark', QUICK],
      ['with no record', { stage: 'work', triage: undefined }],
    ] as const)
      for (const aside of ['parked', 'stalled']) {
        const id = await old(w, work);
        okay(await w.stage(id, aside));
        okay(await w.stage(id, 'work'));
        expect({ name, aside, stage: (await w.flow(id)).stage }).toEqual({ name, aside, stage: 'work' });
      }
    await w.host.stop();
  });

  test('with the quick mark: its ferret’s done finishes it', async () => {
    const w = await world();
    const id = await old(w, QUICK);
    await w.done('f1', 'the gate is green');
    expect((await w.flow(id)).stage).toBe('done');
    await w.host.stop();
  });

  test('with the quick mark and a PR still open: the done is kept and it stays at work', async () => {
    const w = await world();
    const id = await old(w, QUICK);
    okay(await w.send('ferret:f1', `/${id}`, { action: 'link', pr: 'https://github.com/acme/widgets/pull/7' }));
    await w.done('f1', 'the gate is green');
    const flow = await w.flow(id);
    expect(flow.stage).toBe('work');
    expect(flow.doneSignalledAt).toBeDefined();
    await w.host.stop();
  });

  const LOOKING = {
    stage: 'discovery',
    triage: triage({
      size: 'medium',
      clarity: clarity({ noBlockingUnknowns: false }),
      discovery: ['investigation'],
      assumptions: [{ text: 'which green', blocking: true }],
    }),
  };
  test('a make that stands at discovery with an open question is read, ends it by the old command and goes to its plan', async () => {
    const w = await world();
    const id = await old(w, LOOKING);
    expect((await w.view(id)).laneId).toBeDefined();
    const clear = { discovery: { outcome: { outcome: 'clear' }, settle: ['which green'] } };
    okay(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.stage(id, 'spec'));
    expect((await w.flow(id)).stage).toBe('spec');
    await w.host.stop();
  });

  test('a Discovery from before, at work with its plan: the done of its lead ends it, and its words are the answer', async () => {
    const w = await world();
    const record = triage({ kind: 'find-out', size: 'medium' });
    const id = await old(w, { kind: 'find-out', stage: 'work', triage: record, spec: APPROVED_SPEC });
    await w.done('f1', 'the gate was green');
    expect(await w.flow(id)).toMatchObject({ stage: 'done', answer: { text: 'the gate was green' } });
    await w.host.stop();
  });

  test('a vague wish goes on when the child that scoped it ends by the new command', async () => {
    const w = await world();
    const id = await old(w, {
      ...LOOKING,
      triage: triage({
        size: 'medium',
        clarity: clarity({ doneCheckable: false, noBlockingUnknowns: false }, true),
        discovery: ['scoping'],
        assumptions: [{ text: 'what is wished', blocking: true }],
      }),
    });
    const child = await w.own('Scope the gate', 'Scope the gate', { parent: { id } });
    await w.change(child, {
      kind: 'find-out',
      stage: 'work',
      origin: { kind: 'scoping', of: id },
      triage: triage({ kind: 'find-out', size: 'small' }),
    });
    await w.change(id, { made: [child] });
    const clear = { discovery: { outcome: { outcome: 'clear' }, settle: ['what is wished'] } };
    refused(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.answers(child, { answer: 'A green gate.' }));
    okay(await w.stage(id, 'discovery', 'ferret:f1', clear));
    okay(await w.stage(id, 'spec'));
    await w.host.stop();
  });
});

describe('what a lead reads after the owner’s yes to its plan, from the Board as the program builds it', () => {
  test.each([
    [
      'a plan that names a check',
      false,
      'When it is built and checked, finish it with `fy task stage ID built --reason "<what you checked>"`.',
    ],
    [
      'a plan that says merged green: a merge moves nothing by itself, so it reads how the task ends',
      true,
      'Open its pull request and see it merged green, then finish it with `fy task stage ID built --reason "<what you checked>"`, unless your own `fy task on-merge` has moved it by then.',
    ],
  ])('%s', async (_name, isMergedGreen, ending) => {
    const told: Told = new Map();
    const w = await world(told);
    const record = triage({ size: 'medium' });
    const id = await w.wish('Garden clock', 'Set the garden clock right', { assignee: 'f1' });
    okay(await w.triages(id, { size: 'medium' }));
    const written = plan(record);
    const markdown = isMergedGreen ? written.replace('- run: `bun test` (proves G1)', 'merged green') : written;
    expect(markdown === written).toBe(!isMergedGreen);
    okay(await w.send('ferret:f1', `/${id}/spec`, { markdown }, 'PUT'));

    okay(await w.send('owner', `/${id}/spec/approve`, {}));
    await w.host.settle();

    const lines = [...told.values()].filter(each => each.line.includes('The owner approved the spec'));
    expect(lines).toEqual([
      {
        ferret: 'f1',
        line: `The owner approved the spec of &${id} (version 1): go on with it. ${ending.replace('ID', id)}`,
      },
    ]);
    await w.host.stop();
  });
});
