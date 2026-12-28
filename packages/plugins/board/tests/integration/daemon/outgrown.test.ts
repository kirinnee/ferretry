import { describe, expect, test } from 'bun:test';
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
  const folder = { loose };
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
    if (args.includes('-g')) return said(`${'a'.repeat(40)}\0HEAD@{1000}\0commit: long ago\0${'1000'}\n`);
    return said(`${'a'.repeat(40)}\n`);
  };
  const ferrets = new FakeFerrets();
  ferrets.add({ id: NOVA, name: 'nova', folder: '/work/f1', state: 'working' });
  const time = { now: () => '2026-11-06T09:00:00.000Z' as Instant };
  const talk = fakeConversation({ now: () => time.now() });
  const base = await boot({
    spawn: git as never,
    uses: { conversation: talk },
    realFerrets: { plugins: [], fakes: { ferrets } },
  });
  time.now = () => base.host.clock.now();
  const { id } = await makeTask(base.host, { title: 'Say one day ago' });
  const post = async (path: string, body: object) =>
    await base.host.request('POST', `/v1/board/tasks/${id}/${path}`, { body: body as never, headers: as('ferret:f1') });
  const task = async () => (await base.store.get(id as never)) as Task;
  const triaged = await post('triage', { triage: triage({ size: 'tiny' }) });
  if (triaged.status !== 200) throw new Error(triaged.body);
  await base.host.clock.advance(1_000);
  const sweeps = async () => {
    await base.host.clock.advance(31_000);
    await base.jobs.get('board-sweep')?.run(new AbortController().signal);
    await base.host.settle();
  };
  return {
    ...{ id, post, task, folder, sweeps, ferrets },
    stage: async () => (await task()).work.stage,
    story: async () =>
      (await task()).history.flatMap(event =>
        event.type === 'note' && event.actor.kind === 'daemon' ? [event.text] : [],
      ),
    done: async () => {
      await base.observe('ferret.done', { ferret: NOVA, message: 'it is built' });
      await base.host.settle();
    },
    /** What the Board said to its ferret about this. */
    asked: async () =>
      (await talk.sends(NOVA)).sends.map(sent => sent.message).filter(message => message.includes('You called &')),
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

  test('two files and 21 lines: its done asks once, and done said again goes through', async () => {
    const w = await world(WORKERS);
    await w.done();
    expect(await w.stage()).toBe('work');
    expect(await w.asked()).toHaveLength(1);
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

  test('the command is answered with the same question, and the same command goes through the next time', async () => {
    const w = await world(WORKERS);
    const first = await w.post('stage', DONE);
    expect([first.status, first.body.includes('Is it still the change you triaged?')]).toEqual([409, true]);
    expect(await w.stage()).toBe('work');
    expect((await w.post('stage', DONE)).status).toBe(200);
    expect(await w.stage()).toBe('done');
  });

  test('it says that it grew: back on the way to a plan, and a done moves nothing any more', async () => {
    const w = await world(WORKERS);
    await w.done();
    const answer = await w.post('triage', { triage: triage({ size: 'medium' }) });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({ grew: true, route: 'spec' });
    expect(await w.stage()).toBe('triage');
    await w.done();
    expect(await w.stage()).toBe('triage');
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

  test('a folder nobody can count: no question, done goes through, and the story says that it was not counted', async () => {
    const w = await world('no git');
    await w.done();
    expect(await w.stage()).toBe('done');
    expect(await w.asked()).toEqual([]);
    expect(await w.story()).toEqual([
      'whether it is still tiny was not asked, for its change was not counted: the folder has no git',
    ]);
  });
});
