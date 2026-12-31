/**
 * ONE FERRET ASKS ONCE WHETHER TO COMMIT, over the real Asks and a real git folder. Git answers for the whole folder, so with two small changes in it two items used to
 * ask the same; a press on the one did nothing to the other, which then asked about nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diskRoot } from '@ferretry/kernel/testing';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import type { Task, TaskId } from '../../../contract/index.ts';
import { GitChangeRead } from '../../../daemon/adapters/change-read.ts';
import { type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
import { roadRig } from '../../support/road.ts';
import { workTask } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';

const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const LINE = 'The change lies in the folder, not committed.';
const NEED = 'Commit it now, or leave it?';

let rig: AsksRig;
let topics: TopicsService;
let parent = '';
let now = T(0);
beforeAll(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-one-commit-')));
  rig = await asksRig({ now: () => now });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: () => now },
    publish: { changed: () => {} },
    activity: () => 'unavailable',
  });
});
afterAll(async () => {
  await rig.dispose();
  await rm(parent, { recursive: true, force: true });
});

const run = async (program: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
  const child = Bun.spawn([program, ...args], {
    ...{ stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '', ...env } },
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { stdout, stderr, exitCode: await child.exited, signal: null };
};

const event = (type: string, minute: number, more: object = {}) => ({
  ...{ type, at: T(minute), seq: minute, actor: { kind: 'ferret', name: 'Nova', ferret: 'nova' } },
  ...more,
});

let made = 0;
/** One git folder and the ferrets in it; `minute` is the clock of everything. */
const world = async () => {
  made += 1;
  const { root, folder } = await diskRoot(join(parent, String(made)));
  let minute = 0;
  const at = (to: number): void => {
    minute = to;
    now = T(to);
  };
  const git = async (...args: readonly string[]): Promise<void> => {
    const done = await run('git', ['-C', folder, ...args], {
      ...{ HOME: parent, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_DATE: T(minute), GIT_COMMITTER_DATE: T(minute) },
      ...{ GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test' },
      ...{ GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' },
    });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
  };
  const write = async (path: string, text: string): Promise<void> => {
    await writeFile(join(folder, path), text);
    await utimes(join(folder, path), new Date(T(minute)), new Date(T(minute)));
  };
  await write('README.md', 'The shop.\n');
  await git('init', '-q', '-b', 'main');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'the shop');

  const tasks = new Map<string, Task>();
  const working = new Set<string>();
  const warned: string[] = [];
  const spawn = {
    run: async (
      program: string,
      args: readonly string[],
      options?: { readonly env?: Readonly<Record<string, string>> },
    ) => await run(program, args, options?.env),
  };
  const find = new Proxy(rig.service().view('board'), {
    get: (target, name) => {
      if (name === 'readAgenda') return (item: never) => topics.readAgenda(item, { existing: false });
      if (name === 'addFact') return (...args: Parameters<TopicsService['addFact']>) => topics.addFact(...args);
      if (name === 'changeFact')
        return (...args: Parameters<TopicsService['changeFact']>) => topics.changeFact(...args);
      const member = Reflect.get(target, name) as unknown;
      return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(target) : member;
    },
  }) as AsksApiV2;
  const road = roadRig({ ...{ now: Date.parse(T(0)), hears: new Set<string>(), above: {}, names: {}, warned } });
  const above: Record<string, readonly string[]> = {};
  const wiring = resultWiring({
    store: { get: async (id: string) => tasks.get(id), workAt: async () => [] },
    now: () => Date.parse(now),
    standing: async () => ({ kind: 'none' }),
    ferrets: { get: async (id: string) => ({ name: id, state: working.has(id) ? 'working' : 'idle' }) },
    tail: async () => [],
    find,
    change: async (task: Task, from?: string) =>
      await new GitChangeRead(spawn as never).read(folder, from ?? task.createdAt, [], root),
    asks: { state: async () => 'none' },
    door: road.door(),
    above: async (ferret: string) => above[ferret] ?? [],
    unread: { tasks: async () => [], put: async () => {}, end: async () => {}, over: async () => {} },
    warn: (message: string) => void warned.push(message),
  } as unknown as ResultNeeds);

  /** `ferret` makes one small change at this minute, ends its task and tells it on an item of `by`; then the Board looks. */
  const changed = async (id: string, ferret: string, from: number, title: string, by = ferret, over = {}) => {
    at(from);
    await write(`${id}.txt`, `${title}\n`);
    const history = [
      event('triaged', from),
      event('staged', from, { to: 'work' }),
      event('staged', from + 1, { to: 'built' }),
    ];
    tasks.set(
      id,
      workTask(
        { stage: 'built', triage: triage({ size: 'tiny' }) },
        {
          ...{ id, title, owner: by, assignee: ferret, parent: null, askedBy: 'person', createdAt: T(from) },
          history: history as never,
        },
      ) as unknown as Task,
    );
    at(from + 2);
    const meta = () => ({ requestId: crypto.randomUUID(), by });
    const topic = await topics.createTopic(
      'asks',
      { topic: { title: `${title} (${id})`, premise: title, tabs: [] } } as never,
      meta(),
      undefined,
      { near: false },
    );
    const item = {
      ...{
        topic: topic.id,
        title,
        type: 'got-it',
        now: `${title}, as you asked.`,
        tabs: 'not-needed',
        after: 'Nothing more.',
      },
      ...{ links: { tasks: [id], artifacts: [] } },
      ...over,
    };
    const { id: ask } = await topics.createItem('asks', { item } as never, meta(), { near: false });
    wiring.moved(id as TaskId);
    await wiring.tidy();
    return ask as string;
  };
  const read = async (ask: string) => {
    const found = await topics.readAgenda(ask as never, { existing: false });
    if (found === undefined) throw new Error(`${ask} is not there`);
    return { ...found, asks: found.agenda.rounds.at(-1)?.action.type, now: found.agenda.whereWeAre };
  };
  const press = async (ask: string, choice: string): Promise<void> =>
    void (await topics.answerAgenda(
      'asks',
      ask as never,
      { etag: (await read(ask)).etag, reply: { type: 'choice', choice } } as never,
      { requestId: crypto.randomUUID(), by: 'host' },
    ));
  /** Its turn ends at this minute, and the Board looks once it is quiet. */
  const turnEnds = async (ferret: string, minuteOf: number): Promise<void> => {
    at(minuteOf);
    await wiring.turnEnded(ferret);
    await wiring.tidy();
    at(minuteOf + 1);
    await wiring.tidy();
    expect(warned).toEqual([]);
  };
  return { at, git, changed, read, press, turnEnds, working, wiring, above };
};

const covers = (...names: readonly string[]) => `${NEED} Your answer also covers: ${names.join('; ')}.`;
const askedOn = (item: string) => `The change lies in the folder, not committed: ^${item} asks whether to commit it.`;

describe('two small changes of one ferret in one folder', () => {
  test('are asked about once, on the first item, which names the second; committed, the second says no more of it', async () => {
    const w = await world();
    const hours = await w.changed('F31', 'nova-a', 1, 'Hours bigger');
    expect((await w.read(hours)).now).toBe(`${LINE}\n\nHours bigger, as you asked.\n\n${NEED}`);
    const blog = await w.changed('F32', 'nova-a', 5, 'Blog page now fast');
    expect((await w.read(hours)).now).toBe(`${LINE}\n\nHours bigger, as you asked.\n\n${covers('Blog page now fast')}`);
    expect(await w.read(blog)).toMatchObject({
      asks: 'got-it',
      now: `${askedOn(hours)}\n\nBlog page now fast, as you asked.`,
    });
    const footer = await w.changed('F33', 'nova-a', 9, 'Footer year');
    expect((await w.read(hours)).now).toEndWith(covers('Blog page now fast', 'Footer year'));

    await w.press(hours, 'commit-it');
    await w.git('add', '-A');
    await w.git('commit', '-q', '-m', 'all three');
    await w.turnEnds('nova-a', 13);
    expect(await w.read(blog)).toMatchObject({
      state: 'open',
      asks: 'got-it',
      now: 'Blog page now fast, as you asked.',
    });
    expect(await w.read(footer)).toMatchObject({ state: 'open', asks: 'got-it', now: 'Footer year, as you asked.' });
  });

  test('left there, the second says so and is never asked about', async () => {
    const w = await world();
    const hours = await w.changed('F34', 'nova-b', 1, 'Hours bigger');
    const blog = await w.changed('F35', 'nova-b', 5, 'Blog page now fast');
    await w.press(hours, 'leave-it');
    await w.turnEnds('nova-b', 9);
    const left = {
      asks: 'got-it',
      now: `${LINE.slice(0, -1)}: you left it there.\n\nBlog page now fast, as you asked.`,
    };
    expect(await w.read(blog)).toMatchObject(left);
    w.wiring.moved('F35' as TaskId);
    await w.turnEnds('nova-b', 12);
    expect(await w.read(blog)).toMatchObject(left);
  });

  test('when the ferret commits only the first, the second is asked about on its own item', async () => {
    const w = await world();
    const hours = await w.changed('F36', 'nova-c', 1, 'Hours bigger');
    const blog = await w.changed('F37', 'nova-c', 5, 'Blog page now fast');
    await w.press(hours, 'commit-it');
    // The press came while it was at work: the end of that turn says nothing yet.
    w.working.add('nova-c');
    await w.turnEnds('nova-c', 9);
    expect((await w.read(blog)).asks).toBe('got-it');
    w.working.delete('nova-c');
    await w.git('add', 'F36.txt');
    await w.git('commit', '-q', '-m', 'the hours');
    await w.turnEnds('nova-c', 12);
    expect(await w.read(blog)).toMatchObject({
      ...{ asks: 'choice', now: `${LINE}\n\nBlog page now fast, as you asked.\n\n${NEED}` },
    });
  });

  test('committed without a press, because he said so in the chat: nothing asks any more', async () => {
    const w = await world();
    const hours = await w.changed('F38', 'nova-d', 1, 'Hours bigger');
    const blog = await w.changed('F39', 'nova-d', 5, 'Blog page now fast');
    await w.git('add', '-A');
    await w.git('commit', '-q', '-m', 'both');
    await w.turnEnds('nova-d', 9);
    expect(await w.read(hours)).toMatchObject({ state: 'open', asks: 'got-it', now: 'Hours bigger, as you asked.' });
    expect(await w.read(blog)).toMatchObject({ asks: 'got-it', now: 'Blog page now fast, as you asked.' });
  });

  test('a change told after the press is asked about by itself', async () => {
    const w = await world();
    const hours = await w.changed('F40', 'nova-e', 1, 'Hours bigger');
    await w.press(hours, 'leave-it');
    const blog = await w.changed('F41', 'nova-e', 5, 'Blog page now fast');
    expect((await w.read(blog)).now).toEndWith(NEED);
  });
});

describe('what is not the same question', () => {
  test('two ferrets in one folder each ask, and so does a lead about two helpers', async () => {
    const w = await world();
    const one = await w.changed('F42', 'nova-f', 1, 'Hours bigger');
    const two = await w.changed('F43', 'nova-g', 5, 'Blog page now fast');
    for (const item of [one, two]) expect((await w.read(item)).now).toEndWith(`\n\n${NEED}`);

    const led = await world();
    led.above['help-a'] = ['lead-h'];
    led.above['help-b'] = ['lead-h'];
    const first = await led.changed('F44', 'help-a', 1, 'Hours bigger', 'lead-h');
    const second = await led.changed('F45', 'help-b', 5, 'Blog page now fast', 'lead-h');
    for (const item of [first, second]) expect((await led.read(item)).now).toEndWith(`\n\n${NEED}`);
  });

  test('a question in the ferret’s own words is never changed: the next change points to it, and asks for itself when only the first was committed', async () => {
    const w = await world();
    const now = 'Hours bigger, as you asked. It is not committed.\n\nShall I commit it?';
    const options = [{ label: 'Commit it' }, { label: 'Wait' }];
    const own = { now, type: 'choice', options, recommended: 'Commit it', why: 'It is tested.', after: 'I commit it.' };
    const hours = await w.changed('F46', 'nova-i', 1, 'Hours bigger', 'nova-i', own);
    const blog = await w.changed('F47', 'nova-i', 5, 'Blog page now fast');
    expect(await w.read(hours)).toMatchObject({ asks: 'choice', now });
    expect(await w.read(blog)).toMatchObject({
      asks: 'got-it',
      now: `${askedOn(hours)}\n\nBlog page now fast, as you asked.`,
    });
    await w.press(hours, 'commit-it');
    await w.git('add', 'F46.txt');
    await w.git('commit', '-q', '-m', 'the hours');
    await w.turnEnds('nova-i', 9);
    expect(await w.read(blog)).toMatchObject({
      asks: 'choice',
      now: `${LINE}\n\nBlog page now fast, as you asked.\n\n${NEED}`,
    });
  });

  test('beside a message the ferret reads where another change goes, once for each question, and nothing when none waits', async () => {
    const w = await world();
    expect(await w.wiring.besideMessage('nova-j')).toBeUndefined();
    const hours = await w.changed('F48', 'nova-j', 1, 'Hours bigger');
    expect(await w.wiring.besideMessage('nova-j')).toBe(
      `^${hours} asks the owner whether to commit. Another change they want now goes on an item of its own, as a Got it: ^${hours} then asks for that one too.`,
    );
    expect(await w.wiring.besideMessage('nova-j')).toBeUndefined();
    expect(await w.wiring.besideMessage('nova-k')).toBeUndefined();
    await w.press(hours, 'leave-it');
    const blog = await w.changed('F49', 'nova-j', 5, 'Blog page now fast');
    expect(await w.wiring.besideMessage('nova-j')).toStartWith(`^${blog} asks`);
  });
});
