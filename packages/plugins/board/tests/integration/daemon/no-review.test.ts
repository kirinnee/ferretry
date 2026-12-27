import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { MAX_TASK_NOTE_LENGTH, RoundRoles } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A task that can have no review does not stand before a locked door: the ferret's move is refused, the owner has ONE item, and his
 * press moves it. Over the real Board half, with whoever runs the rounds saying how many runtimes there are.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };

const world = async () => {
  const machine = { oneRuntime: true, down: false };
  const rounds = implementDaemon(
    definePlugin({
      id: 'rounds',
      title: 'Rounds (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({
        hooks: {
          'board.round-roles': () => [
            {
              id: 'rounds',
              item: {
                oneRuntime: async () => {
                  if (machine.down) throw new Error('Runtimes is not up');
                  return machine.oneRuntime;
                },
              },
            },
          ],
        },
      }),
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder: '/work/f1' });
  const head = { sha: 'a'.repeat(40) };
  /** What git says changed. */
  const changed = { files: ['src/badge.ts'] };
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    realFerrets: { plugins: [rounds] as never, fakes: { ferrets } },
    // A git with one commit since the task began.
    spawn: (_program, args) => {
      const said = (stdout: string, exitCode = 0) => ({ stdout, stderr: '', exitCode, signal: null });
      if (args.includes('--is-inside-work-tree')) return said('true\n');
      if (args.includes('--show-prefix')) return said('\n');
      if (args.includes('-g')) {
        const now = String(Math.floor(Date.now() / 1000) + 60);
        return said(`${head.sha}\0HEAD@{${now}}\0commit: the change\0${now}\n`);
      }
      if (args.includes('for-each-ref')) return said('refs/heads/main\n');
      if (args.includes('rev-list')) return said(`${head.sha}\n`);
      if (args.includes('diff')) return said(changed.files.map(file => `3\t1\t${file}\0`).join(''));
      return said(args.includes('HEAD') ? `${head.sha}\n` : '');
    },
  });
  const made = await makeTask(base.host);
  await base.store.write(made.id as never, async current => ({
    task: {
      ...(current as object),
      laneId: 'doing',
      work: { kind: 'make', stage: 'work', topic: TOPIC, triage: triage(), spec: APPROVED_SPEC },
    } as never,
    result: undefined,
  }));
  const build = async () =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage: 'built', reason: 'it is done' },
      headers: as('ferret:f1'),
    });
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));
  const press = async (choice: string, click: string) => {
    const open = items().find(ask => ask.state === 'open');
    if (open === undefined) throw new Error('there is no open item');
    await base.ownerAnswer(open.id, choice, undefined, 'host', click);
    const answer = base.asks.answers.filter(each => each.ask === open.id).at(-1);
    for (let twice = 0; twice < 2; twice += 1) {
      base.host.emit(AskAnsweredV2, { ask: open.id as never, answerId: answer?.answerId as never, raiser: 'board' });
      await base.host.settle();
    }
  };
  const task = async () => await base.store.get(made.id as never);
  return { ...base, id: made.id, machine, head, changed, build, items, press, task };
};

describe('a task no review can run for', () => {
  test('a ferret’s move is refused, the owner has one item, and Accept builds the task as his act', async () => {
    const w = await world();
    const refused = await w.build();
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('no review can run here: only one runtime is set up');
    expect(refused.body).toContain('ask nothing about it yourself');
    await w.build();
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Built, not reviewed: Badge colour');
    // Each fact on a line of its own.
    expect(item?.context).toMatch(/^- Committed in its folder since the task began/mu);
    expect(item?.why).toContain('nobody else has looked. No review can run here: only one runtime is set up');
    // The item counts; the names stand in the task's history.
    expect(item?.context).toContain('4 lines in 1 file. The names are on the task.');
    const names = (await w.task())?.history.flatMap(event => (event.type === 'note' ? [event.text] : [])) ?? [];
    expect(names.filter(text => text.startsWith('what the owner is asked about'))).toEqual([
      'what the owner is asked about: files: src/badge.ts; commits: aaaaaaaaaa',
    ]);
    expect(item?.context).toContain('add a second runtime in Settings');

    await w.press('accept', 'click-1');
    const built = await w.task();
    expect(built?.work?.stage).toBe('built');
    const moves = built?.history.filter(event => event.type === 'staged' && 'to' in event && event.to === 'built');
    expect(moves).toHaveLength(1);
    expect(moves?.[0]).toMatchObject({
      actor: { kind: 'owner' },
      reason: 'the owner accepted it without a review, at aaaaaaaaaa',
    });
    await w.host.stop();
  });

  test('the owner has the item also when the names are too long for a note, or the note cannot be written', async () => {
    const long = await world();
    long.changed.files = Array.from({ length: 16 }, (_, at) => `src/${String(at)}/${'long-folder/'.repeat(22)}a.ts`);
    expect((await long.build()).body).toContain('ask nothing about it yourself');
    expect(long.items()).toHaveLength(1);
    const notes = (await long.task())?.history.flatMap(event => (event.type === 'note' ? [event.text] : [])) ?? [];
    const [names] = notes.filter(text => text.startsWith('what the owner is asked about: files: src/0/'));
    expect(names?.length).toBe(MAX_TASK_NOTE_LENGTH);
    await long.host.stop();

    const broken = await world();
    const refusing = await broken.db.mutate({
      request: { caller: 'test', requestId: 'no-names', digest: 'x', result: '{}' },
      statements: [
        {
          sql: `CREATE TRIGGER no_names BEFORE INSERT ON card_events WHEN NEW.text LIKE 'what the owner is asked about%' OR NEW.data LIKE '%what the owner is asked about%' BEGIN SELECT RAISE(ABORT, 'no'); END`,
          params: [],
        },
      ],
    });
    expect(refusing.ok).toBe(true);
    expect((await broken.build()).body).toContain('ask nothing about it yourself');
    expect(broken.items()).toHaveLength(1);
    expect(JSON.stringify((await broken.task())?.history)).not.toContain('what the owner is asked about');
    await broken.host.stop();
  });

  test('Leave it open keeps it at work and says why on the task; a new commit asks again, once', async () => {
    const w = await world();
    await w.build();
    await w.press('leave-open', 'click-1');
    const left = await w.task();
    expect(left?.work?.stage).toBe('work');
    expect(JSON.stringify(left?.history)).toContain('the owner leaves it open');

    const same = await w.build();
    expect(same.status).toBe(409);
    expect(same.body).toContain('the owner has answered that already');
    expect(w.items()).toHaveLength(1);

    w.head.sha = 'b'.repeat(40);
    await new Promise(resolve => setTimeout(resolve, 0));
    await w.build();
    await w.build();
    expect(w.items()).toHaveLength(2);
    await w.host.stop();
  });

  test('a yes does not cover a commit made after the question: the item stays, and the next one names the new commit', async () => {
    const w = await world();
    await w.build();
    w.head.sha = 'b'.repeat(40);
    const refused = await w.press('accept', 'click-1').then(
      () => 'taken',
      (error: unknown) => String(error),
    );
    expect(refused).toContain('have not been shown all of the work');
    expect((await w.task())?.work?.stage).toBe('work');
    expect(w.items().map(item => item.state)).toEqual(['open']);
    await w.build();
    expect(w.items().filter(item => item.state === 'open')).toHaveLength(1);
    await w.press('accept', 'click-2');
    const built = await w.task();
    expect(built?.work?.stage).toBe('built');
    expect(JSON.stringify(built?.history)).toContain('at bbbbbbbbbb');
    await w.host.stop();
  });

  test('accepted, put back, built again with the same commit: that yes counts and he is not asked; new work asks him anew', async () => {
    const w = await world();
    const back = async () =>
      await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
        body: { stage: 'work', reason: 'the wrong folder' },
        headers: as('ferret:f1'),
      });
    await w.build();
    await w.press('accept', 'click-1');
    expect((await back()).status).toBe(200);

    const again = await w.build();
    expect(again.status).toBe(200);
    expect(again.body).toContain('The owner accepted the same work before');
    expect((await w.task())?.work.stage).toBe('built');
    expect((await w.task())?.history.findLast(event => event.type === 'staged')).toMatchObject({
      actor: { kind: 'owner' },
      reason: 'the owner accepted the same work without a review before',
    });
    expect(w.items()).toHaveLength(1);

    // Its ferret says done instead: the same, and it is told nothing that is not so.
    await back();
    await w.host.request('POST', `/v1/board/tasks/${w.id}`, { body: { action: 'focus' }, headers: as('ferret:f1') });
    await w.observe('ferret.done', { ferret: 'f1', message: 'it is finished' });
    expect((await w.task())?.work.stage).toBe('built');
    expect(w.items()).toHaveLength(1);

    await back();
    w.head.sha = 'd'.repeat(40);
    expect((await w.build()).status).toBe(409);
    expect((await w.task())?.work.stage).toBe('work');
    expect(w.items()).toHaveLength(2);
    await w.host.stop();
  });

  test('with a second runtime there is no item, only the ordinary next step', async () => {
    const w = await world();
    w.machine.oneRuntime = false;
    const refused = await w.build();
    expect(refused.status).toBe(409);
    expect(refused.body).toContain(`fy round start ${w.id}`);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('his item stays while nobody can say, closes itself once a second runtime is there, and the lead reads what comes next', async () => {
    const w = await world();
    await w.build();
    w.machine.down = true;
    await w.jobs.get('board-sweep')?.run(new AbortController().signal);
    expect(w.items()[0]?.state).toBe('open');
    expect((await w.build()).body).toContain('The owner is asked by itself to accept it without a review');
    w.machine.down = false;
    w.machine.oneRuntime = false;
    expect((await w.build()).body).toContain(`fy round start ${w.id}`);
    expect(w.items()[0]?.state).not.toBe('open');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('a ferret that may not move the task raises nothing', async () => {
    const w = await world();
    const refused = await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'built', reason: 'not mine' },
      headers: as('ferret:stranger'),
    });
    expect(refused.status).not.toBe(200);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });
});
