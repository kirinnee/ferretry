import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { MAX_TASK_NOTE_LENGTH, RoundRoles } from '../../../contract/index.ts';
import { REVIEWS } from '../../../contract/reviews-file.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * A task that can have no review does not stand before a locked door: the ferret's move is refused, the owner has ONE item, and his
 * press moves it. Over the real Board half, with whoever runs the rounds saying how many runtimes there are.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };

const world = async () => {
  // Loops is on and could review: it changes nothing for a task no loop took.
  const rounds = implementDaemon(
    definePlugin({
      ...{ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [] },
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({
        hooks: { 'board.round-roles': () => [{ id: 'rounds', item: { oneRuntime: async () => false } }] },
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
  const made = await makeTask(base.host, { title: 'Change the paint price' });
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
  /** The owner wants it otherwise: its ferret puts the task back at its plan, the one way there is from built, and the owner says yes to the same plan again. */
  const back = async () => {
    const post = async (path: string, body: object, who: string) => {
      const sent = await base.host.request('POST', `/v1/board/tasks/${made.id}/${path}`, { body, headers: as(who) });
      expect(sent.status, String(sent.body)).toBe(200);
    };
    await post('stage', { stage: 'spec', reason: 'the wrong price' }, 'ferret:f1');
    await post('spec/approve', { version: 1 }, 'owner');
    expect((await task())?.work.stage).toBe('work');
    expect((await task())?.work.spec?.version).toBe(1);
  };
  return { ...base, id: made.id, head, changed, build, items, press, task, back };
};

describe('the one item about a task of the four, with Loops on and no loop on it', () => {
  test('a ferret’s move is refused, the owner has one item, and Accept builds the task as his act', async () => {
    const w = await world();
    const refused = await w.build();
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('nobody else has looked at');
    expect(refused.body).not.toMatch(/\bloops?\b|\brounds?\b/iu);
    await w.build();
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Needs your look: Change the paint price');
    // Each fact on a line of its own.
    expect(item?.context).toMatch(/^- Committed in its folder since the task began/mu);
    expect(item?.why).toBe('Nobody else has looked at this yet.');
    // The item counts; the names stand in the task's history.
    expect(item?.context).toContain('4 lines in 1 file. The names are on the task.');
    const names = (await w.task())?.history.flatMap(event => (event.type === 'note' ? [event.text] : [])) ?? [];
    expect(names.filter(text => text.startsWith('what the owner is asked about'))).toEqual([
      'what the owner is asked about: files: src/badge.ts; commits: aaaaaaaaaa',
    ]);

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
    expect((await long.build()).status).toBe(409);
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
    expect((await broken.build()).status).toBe(409);
    expect(broken.items()).toHaveLength(1);
    expect(JSON.stringify((await broken.task())?.history)).not.toContain('what the owner is asked about');
    await broken.host.stop();
  });

  test('Leave it open keeps the task at work and the item open; a new commit asks in its place, once', async () => {
    const w = await world();
    await w.build();
    // Taken with `then`: `expect(…).rejects` holds the loop the press itself needs, and the row never ends.
    const said = await w.press('leave-open', 'click-1').then(
      () => 'taken',
      (error: unknown) => String(error),
    );
    expect(said).toContain('It stays open, and this stays here.');
    const left = await w.task();
    expect(left?.work?.stage).toBe('work');
    expect(JSON.stringify(left?.history)).toContain('the owner leaves it open');

    const same = await w.build();
    expect(same.status).toBe(409);
    expect(same.body).toContain('ask nothing about it yourself');
    expect(w.items().map(item => item.state)).toEqual(['open']);

    w.head.sha = 'b'.repeat(40);
    await new Promise(resolve => setTimeout(resolve, 0));
    await w.build();
    await w.build();
    expect(w.items()).toHaveLength(2);
    expect(w.items().filter(item => item.state === 'open')).toHaveLength(1);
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

  test('what a loop passed is built with no question; sent back with the same plan, that old pass says nothing of the new work and the owner is asked', async () => {
    const w = await world();
    w.host.state('board').plant(
      REVIEWS as never,
      JSON.stringify({
        format: 1,
        tasks: { [w.id]: { specVersion: 1, sha: 'a'.repeat(40), at: '2020-01-01T00:00:00.000Z' } },
      }),
    );
    const passed = await w.build();
    expect(passed.status, String(passed.body)).toBe(200);
    expect(w.items()).toHaveLength(0);

    await w.back();
    w.head.sha = 'c'.repeat(40);
    expect((await w.build()).status).toBe(409);
    expect((await w.task())?.work.stage).toBe('work');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('accepted, sent back by the owner, built again with the same commit and with a new one: they are asked each time, on one open item', async () => {
    const w = await world();
    const open = () => w.items().filter(item => item.state === 'open');
    await w.build();
    await w.press('accept', 'click-1');
    expect((await w.task())?.work.stage).toBe('built');
    await w.back();

    const same = await w.build();
    expect(same.status, String(same.body)).toBe(409);
    expect((await w.task())?.work.stage).toBe('work');
    expect(open(), 'the same commit').toHaveLength(1);
    const asked = open()[0]?.id;

    w.head.sha = 'd'.repeat(40);
    expect((await w.build()).status).toBe(409);
    expect((await w.build()).status).toBe(409);
    expect((await w.task())?.work.stage).toBe('work');
    expect(open(), 'a new commit').toHaveLength(1);
    expect(open()[0]?.id).not.toBe(asked);

    await w.press('accept', 'click-2');
    expect((await w.task())?.work.stage).toBe('built');
    expect(open()).toHaveLength(0);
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
