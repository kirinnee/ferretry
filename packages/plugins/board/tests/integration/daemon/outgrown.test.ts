import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import type { Task } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A tiny task that grew, through the real Board half: its routes, its ferret's done and its clock. Git is a stand-in that answers with what lies in the folder. */
const NOVA = ferretId('f1');
type Loose = Readonly<Record<string, number>>;

const world = async (loose: Loose | 'no git') => {
  const folder = { loose, committed: false };
  /** The ferret's own item, "commit it, or leave it?"; `undefined`: it raised none. */
  const item = { is: undefined as 'open' | 'commit-it' | 'leave-it' | undefined, at: '' };
  const agenda = () => ({
    agenda: {
      ...{ title: 'It is built', premise: 'You asked for it.', whereWeAre: '', context: '' },
      links: { tasks: ['F1'] },
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'commit-it', label: 'Commit it' },
              { id: 'leave-it', label: 'Leave it' },
            ],
          },
          ...(item.is === 'open'
            ? {}
            : { reply: { at: item.at, by: 'host', answer: { effect: 'choose', choice: item.is, version: 1 } } }),
        },
      ],
    },
  });
  const through = (view: AsksApiV2): AsksApiV2 =>
    new Proxy(view, {
      get: (target, name) => {
        if (name === 'find')
          return async (query: { in?: string }) =>
            query.in === 'ferret:f1' && item.is !== undefined
              ? {
                  rows: [{ id: 'A5', raiser: 'f1', at: item.at, state: item.is === 'open' ? 'open' : 'closed' }],
                  next: null,
                }
              : await target.find(query as never);
        if (name === 'readAgenda') return async (id: string) => (id === 'A5' ? agenda() : undefined);
        if (name === 'addFact') return async () => true;
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  const said = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, signal: null });
  const git = (_program: string, args: readonly string[]) => {
    if (folder.loose === 'no git')
      return { stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null };
    const files = Object.entries(folder.loose);
    if (args.includes('--is-inside-work-tree')) return said('true\n');
    if (args.includes('--show-prefix')) return said('\n');
    if (args.includes('status')) return said(files.map(([path]) => ` M ${path}\0`).join(''));
    if (args.includes('--numstat'))
      return said(files.map(([path, lines]) => `${String(lines)}\t0\t${path}\0`).join(''));
    if (args.includes('--diff-filter=D')) return said('');
    if (args.includes('-g') && folder.committed)
      return said(`${'c'.repeat(40)}\0HEAD@{4102444800}\0commit: the change\0${'4102444800'}\n`);
    if (args.includes('-g')) return said(`${'a'.repeat(40)}\0HEAD@{1000}\0commit: long ago\0${'1000'}\n`);
    return said(`${'a'.repeat(40)}\n`);
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working' });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    ...{ store: new StubAsksV2Store(), through },
    spawn: git as never,
    uses: { conversation: talk },
    realFerrets: { plugins: [], fakes: { ferrets } },
  });
  time.now = () => base.host.clock.now();
  const { id } = await makeTask(base.host, { title: 'Say one day ago' });
  const post = async (path: string, body: object, who = 'f1') =>
    await base.host.request('POST', `/v1/board/tasks/${id}/${path}`, {
      body: body as never,
      headers: as(`ferret:${who}`),
    });
  const task = async () => (await base.store.get(id as never)) as Task;
  const triaged = await post('triage', { triage: triage({ size: 'tiny' }) });
  if (triaged.status !== 200) throw new Error(triaged.body);
  await base.host.clock.advance(1_000);
  /** What stands beside the next message of its lead. Each line is given once, so all of them are kept here. */
  const heard: string[] = [];
  const listen = async () => {
    const rules = base.contribution('ferret.work-rule') as readonly {
      readonly item: { note(ferret: string): Promise<string | undefined> };
    }[];
    for (const rule of rules) heard.push((await rule.item.note(NOVA)) ?? '');
    return heard;
  };
  const sweeps = async () => {
    await base.host.clock.advance(31_000);
    await base.jobs.get('board-sweep')?.run(new AbortController().signal);
    await base.host.settle();
  };
  return {
    ...{ id, post, task, folder, sweeps, ferrets },
    /** Its ferret raises the item, and he presses. */
    tells: () => void Object.assign(item, { is: 'open', at: base.host.clock.now() }),
    presses: (choice: 'commit-it' | 'leave-it') => void Object.assign(item, { is: choice }),
    stage: async () => (await task()).work.stage,
    story: async () =>
      (await task()).history.flatMap(event =>
        event.type === 'note' && event.actor.kind === 'daemon' ? [event.text] : [],
      ),
    /** A helper of its ferret holds the task from now on. */
    handOver: async () => {
      ferrets.add({ id: ferretId('f2'), parent: NOVA, folder: '/work/f1', state: 'working' });
      await base.store.write(id as never, async current => ({
        task: { ...(current as Task), assignee: 'f2' } as never,
        result: undefined,
      }));
      const focused = await base.host.request('POST', `/v1/board/tasks/${id}`, {
        body: { action: 'focus' },
        headers: as('ferret:f2'),
      });
      if (focused.status !== 200) throw new Error(String(focused.body));
    },
    done: async (who: string = NOVA): Promise<undefined> => {
      await base.observe('ferret.done', { ferret: who, message: 'it is built' });
      await base.host.settle();
    },
    /** What its lead heard about this, beside a message that came anyway. */
    asked: async () => (await listen()).filter(line => line.includes('You called &')),
    told: async () => (await listen()).filter(line => line.includes('The owner has the result of &')),
    /** The Board sent it nothing for that: nobody was woken. */
    woken: async () =>
      (await talk.sends(NOVA)).sends.map(sent => sent.message).filter(words => words.includes('You called &')),
    /** Its turn ends, and it is quiet for the half minute the Board waits. */
    quiet: async () => {
      await base.observe('turn.ended', {
        ferret: NOVA,
        turn: 't1',
        outcome: 'completed',
        endedAt: base.host.clock.now(),
      });
      ferrets.setState(NOVA, 'idle');
      await sweeps();
    },
  };
};
const WORKERS: Loose = { 'src/list.ts': 9, 'src/server.ts': 12, 'tests/list.test.ts': 8 };
const DONE = { stage: 'done', reason: 'it is built' };

describe('a tiny task before it counts as done', () => {
  test('one line changed is done at once, and nobody is asked', async () => {
    const w = await world({ 'src/list.ts': 2, 'tests/list.test.ts': 1 });
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(await w.asked()).toEqual([]);
    expect(await w.story()).toEqual([]);
  });

  test('two files and 21 lines: its lead says done, and it is done; nobody is asked', async () => {
    const w = await world(WORKERS);
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(await w.asked()).toEqual([]);
  });

  test('its turn ends with no done: it is asked once beside its next message, nobody is woken, and the story says so', async () => {
    const w = await world(WORKERS);
    await w.quiet();
    expect(await w.stage()).toBe('work');
    expect(await w.asked()).toHaveLength(1);
    expect(await w.woken()).toEqual([]);
    expect((await w.asked())[0]).toContain(
      'Since then git counts 2 files and 21 lines in your folder, without tests, edits of others there too (src/list.ts, src/server.ts).',
    );
    expect(await w.story()).toEqual([
      'asked its ferret whether it is still tiny: 2 files and 21 lines without tests (src/list.ts, src/server.ts)',
    ]);
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(await w.asked()).toHaveLength(1);
  });

  test('the command goes through at once', async () => {
    const w = await world(WORKERS);
    expect((await w.post('stage', DONE)).status).toBe(200);
    expect(await w.stage()).toBe('done');
  });

  test('it says that it grew: back on the way to a plan, and its done ends it all the same, with what it lacked in the story', async () => {
    const w = await world(WORKERS);
    await w.quiet();
    const answer = await w.post('triage', { triage: triage({ size: 'medium' }) });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({ grew: true, route: 'spec' });
    expect(await w.stage()).toBe('spec');
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(JSON.stringify((await w.task()).history)).toContain('a plan the owner said yes to');
  });

  test('the turn that made it large ends with no done: its ferret is asked then, once', async () => {
    const w = await world({ 'src/list.ts': 2 });
    await w.quiet();
    expect(await w.asked()).toEqual([]);
    w.folder.loose = WORKERS;
    await w.quiet();
    await w.quiet();
    expect(await w.asked()).toHaveLength(1);
    expect(await w.stage()).toBe('work');
  });

  test('a start of the daemon asks nobody about old tasks and wakes nobody; the next turn does, once', async () => {
    const w = await world(WORKERS);
    w.ferrets.setState(NOVA, 'idle');
    await w.sweeps();
    await w.sweeps();
    expect(await w.asked()).toEqual([]);
    expect(await w.story()).toEqual([]);
    await w.quiet();
    await w.sweeps();
    expect(await w.asked()).toHaveLength(1);
  });

  test('the item "commit it, or leave it?" is open: its lead hears that the owner has the result only after the press', async () => {
    for (const press of ['commit-it', 'leave-it'] as const) {
      const w = await world(WORKERS);
      w.tells();
      await w.quiet();
      expect((await w.asked())[0]).toContain('Then say so: `fy task note F1 "still the change I triaged"`.');
      expect((await w.asked())[0]).not.toContain('task stage');
      await w.quiet();
      expect(await w.asked()).toHaveLength(1);
      expect(await w.told()).toEqual([]);

      w.presses(press);
      if (press === 'commit-it') Object.assign(w.folder, { committed: true, loose: {} });
      await w.quiet();
      expect((await w.told()).join()).toContain('fy task stage F1 done');
      expect(await w.stage()).toBe('work');
    }
  });

  test('a helper that only holds it moves nothing, by its done or by the command', async () => {
    const w = await world(WORKERS);
    await w.handOver();
    await w.done('f2');
    expect(await w.stage()).toBe('work');
    const refused = await w.post('stage', DONE, 'f2');
    expect([refused.status, refused.body.includes('tell your lead')]).toEqual([403, true]);
    expect(await w.stage()).toBe('work');
  });

  test('a folder nobody can count: no question, and done goes through', async () => {
    const w = await world('no git');
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(await w.asked()).toEqual([]);
  });
});
