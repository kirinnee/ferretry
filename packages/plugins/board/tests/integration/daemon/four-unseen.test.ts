import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { Course, type PrLink, type Task, workSpecOf } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * With Loops switched off nobody but its own ferret looks at a task about sign-in, money, deleting or going live. So no way ends it but the
 * owner's own answer: over the real Board half, each way a ferret or the Board itself ends a task.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };
const TINY = { triage: triage({ size: 'tiny', quick: true }), spec: undefined };

/** What git answers in the ferret's folder: no git at all, unless a row says otherwise. */
const NO_GIT = { stdout: '', stderr: 'fatal: not a git repository', exitCode: 128 as number | null, signal: null };

/** A plugin whose ferrets work on the task, and what it says of it now; nothing: it is over. */
const working = (says: () => string | undefined) => {
  const holds = async (tasks: readonly { readonly task: string }[]) => {
    const why = says();
    return new Map(why === undefined ? [] : tasks.map(({ task }) => [task, { why }] as const));
  };
  const plugin = implementDaemon(
    definePlugin({
      ...{ id: 'rounds', title: 'Rounds (fake)', version: '5.0.0', api: 5, core: false, kinds: [] },
      hooks: { takes: [{ hook: Course }] },
    }),
    { build: () => ({ hooks: { 'board.course': () => [{ id: 'rounds', item: { holds } }] } }) },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  return { plugins: [plugin] as never, fakes: { ferrets } };
};

const world = async (
  work: Record<string, unknown> = {},
  title = 'Change the paint price',
  git = NO_GIT,
  holds?: () => string | undefined,
) => {
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    // What was changed cannot be read, and the owner is asked all the same.
    spawn: () => ({ ...git }),
    ...(holds === undefined ? {} : { realFerrets: working(holds) }),
  });
  const made = await makeTask(base.host, { title });
  const write = async (change: (task: Task) => object): Promise<void> => {
    await base.store.write(
      made.id as never,
      async current =>
        ({ task: { ...(current as object), ...change(current as Task) } as never, result: undefined }) as never,
    );
  };
  await write(() => ({
    laneId: 'doing',
    work: { kind: 'make', stage: 'work', topic: TOPIC, triage: triage(), spec: APPROVED_SPEC, ...work },
  }));
  const move = async (stage: string, who = 'ferret:f1') =>
    await base.host.request('POST', `/v1/board/tasks/${made.id}/stage`, {
      body: { stage, reason: 'it is finished' },
      headers: as(who),
    });
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith('board.no-review:'));
  const press = async (choice: string, by?: string, words?: string) => {
    const open = items().find(ask => ask.state === 'open');
    if (open === undefined) throw new Error('there is no open item');
    await base.ownerAnswer(open.id, choice, words, by);
    const answer = base.asks.answers.filter(each => each.ask === open.id).at(-1);
    base.host.emit(AskAnsweredV2, { ask: open.id as never, answerId: answer?.answerId as never, raiser: 'board' });
    await base.host.settle();
  };
  const stage = async () => (await base.store.get(made.id as never))?.work.stage;
  const sweep = async () => await base.jobs.get('board-sweep')?.run(new AbortController().signal);
  return { ...base, id: made.id, write, move, items, press, stage, sweep };
};

describe('a task about one of the four, with Loops switched off', () => {
  test('built is refused, the owner reads one plain item, and Accept finishes it as his act', async () => {
    const w = await world();
    const refused = await w.move('built');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('nobody else has looked at');
    await w.move('built');
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Needs your look: Change the paint price');
    expect(item?.why).toBe('Nobody else has looked at this yet.');
    expect(item?.context).toContain('It is about money.');
    expect(JSON.stringify(item)).not.toMatch(/\b(?:loop|round)s?\b/iu);
    await w.press('accept');
    const built = await w.store.get(w.id as never);
    expect(built?.work.stage).toBe('built');
    expect(built?.history.findLast(event => event.type === 'staged')?.actor).toMatchObject({ kind: 'owner' });
    await w.host.stop();
  });

  test('an act goes straight to done, so done is held, and Accept makes it done', async () => {
    const w = await world({ kind: 'act', triage: triage({ kind: 'act' }) }, 'Delete the old backups');
    expect((await w.move('done')).status).toBe(409);
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.context).toContain('It is about deleting something.');
    await w.press('accept');
    expect(await w.stage()).toBe('done');
    await w.host.stop();
  });

  test('a tiny one from before the update is held at done as well', async () => {
    const w = await world(TINY);
    expect((await w.move('done')).status).toBe(409);
    expect(await w.stage()).toBe('work');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('triaged anew while it is at work, a tiny one does not turn into work on his word', async () => {
    const w = await world(TINY);
    const again = await w.host.request('POST', `/v1/board/tasks/${w.id}/triage`, {
      body: { triage: triage({ size: 'small' }) },
      headers: as('ferret:f1'),
    });
    expect(again.status).not.toBe(200);
    expect((await w.store.get(w.id as never))?.work.triage?.size).toBe('tiny');
    expect((await w.move('done')).status).toBe(409);
    expect(await w.stage()).toBe('work');
    await w.host.stop();
  });

  test('its ferret says done: nothing moves, and the owner is asked', async () => {
    const w = await world(TINY);
    const focused = await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
      body: { action: 'focus' },
      headers: as('ferret:f1'),
    });
    expect(focused.status).toBe(200);
    await w.observe('ferret.done', { ferret: 'f1', message: 'the price is changed' });
    expect(await w.stage()).toBe('work');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('a done kept from before, whose pull request was closed unmerged: the Board asks and does not finish it', async () => {
    const w = await world({ ...TINY, doneSignalledAt: '2026-11-06T09:00:00.000Z' });
    await w.write(task => ({
      links: {
        ...task.links,
        prs: [
          {
            ...{ url: 'https://github.com/o/r/pull/2', number: 2, repo: 'o/r', state: 'closed', draft: false },
            ...{ checks: 'passing', checksRevision: 'a'.repeat(40), mergedAt: null, mergeSha: null, releasedIn: null },
            polledAt: '2026-11-06T09:00:00.000Z',
          } as PrLink,
        ],
      },
    }));
    await w.sweep();
    await w.sweep();
    expect(await w.stage()).toBe('work');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('a lead who answers the item accepts nothing', async () => {
    const w = await world();
    await w.move('built');
    await w.press('accept', 'ferret:f1').catch(() => undefined);
    expect(await w.stage()).toBe('work');
    await w.host.stop();
  });

  test('left open, the same item stays with the owner, says so, and Accept still ends the task later', async () => {
    const w = await world();
    await w.move('built');
    for (const press of [1, 2])
      expect(
        await w.press('leave-open', undefined, press === 2 ? 'Show me the old price first.' : undefined).then(
          () => 'taken',
          (error: unknown) => String(error),
        ),
        String(press),
      ).toContain('It stays open, and this stays here. Press Accept it when you have looked');
    const task = await w.store.get(w.id as never);
    expect(JSON.stringify(task)).toContain('the owner wrote: Show me the old price first.');
    const again = await w.move('built');
    expect(again.status).toBe(409);
    expect(w.items()).toHaveLength(1);
    expect(await w.stage()).toBe('work');
    await w.press('accept');
    await w.sweep();
    expect(await w.stage()).toBe('built');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('left open, the item closes by itself once a loop has built the task', async () => {
    const w = await world();
    await w.move('built');
    await w.press('leave-open').catch(() => undefined);
    await w.sweep();
    expect(w.items().map(item => item.state)).toEqual(['open']);
    await w.write(task => ({ work: { ...task.work, stage: 'built' } }));
    await w.sweep();
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.state).not.toBe('open');
    await w.host.stop();
  });

  test('risk medium and a plan that decides who gets in: each way to the end reads the plan’s text, and the item stands', async () => {
    const markdown = '## Goal\n\nA new code for a guest.\n\n## Risk\n\nThis decides who gets in.\n';
    const work = {
      triage: triage({ risk: { level: 'medium', tags: [] } }),
      spec: workSpecOf({ version: 1, markdown, approved: APPROVED_SPEC.approved }),
    };
    const w = await world(work, 'New code for guests');
    // A page of tasks never carries the text, so a decision taken from one would be silent here.
    const [short] = await w.store.workAt(['work']);
    expect(short?.work.spec?.markdown).toBeUndefined();
    expect((await w.move('built')).status).toBe(409);
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.context).toContain('It is about the sign-in.');
    await w.sweep();
    await w.sweep();
    expect(w.items().map(item => item.state)).toEqual(['open']);

    const focus = { body: { action: 'focus' }, headers: as('ferret:f1') };
    expect((await w.host.request('POST', `/v1/board/tasks/${w.id}`, focus)).status).toBe(200);
    await w.observe('ferret.done', { ferret: 'f1', message: 'the new code works' });
    await w.sweep();
    expect(await w.stage()).toBe('work');
    expect(w.items().map(item => item.state)).toEqual(['open']);
    await w.press('accept');
    expect(await w.stage()).toBe('built');
    await w.host.stop();
  });

  test('its folder is gone, or has no git: the owner is asked at the first word', async () => {
    const gone = { ...NO_GIT, stderr: "fatal: cannot change to '/gone': No such file or directory" };
    for (const [git, why] of [
      [gone, 'cannot'],
      [NO_GIT, 'no git'],
    ] as const) {
      const w = await world({}, undefined, git);
      expect((await w.move('built')).status).toBe(409);
      expect(w.items()).toHaveLength(1);
      expect(w.items()[0]?.context).toMatch(new RegExp(`What changed cannot be read: .*${why}`, 'u'));
      await w.host.stop();
    }
  });

  test('git never answers: asked again once, then the owner is asked and Accept works', async () => {
    const w = await world({}, undefined, { ...NO_GIT, stderr: '', exitCode: null });
    const first = await w.move('built');
    expect(first.status).toBe(503);
    expect(first.body).toContain('cannot be read right now (git took too long)');
    expect(w.items()).toHaveLength(0);
    for (const again of [1, 2]) expect((await w.move('built')).status, String(again)).toBe(409);
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.context).toContain('What changed cannot be read: git did not answer, twice.');
    await w.press('accept');
    expect(await w.stage()).toBe('built');
    await w.host.stop();
  });

  test('somebody still works on it: their words are the answer and the owner is not asked; once it is over he is', async () => {
    let why: string | undefined = 'its loop still runs: wait for it';
    const w = await world({}, undefined, NO_GIT, () => why);
    const refused = await w.move('built');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('its loop still runs: wait for it');
    await w.host.request('POST', `/v1/board/tasks/${w.id}`, { body: { action: 'focus' }, headers: as('ferret:f1') });
    await w.observe('ferret.done', { ferret: 'f1', message: 'it is finished' });
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    why = undefined;
    expect((await w.move('built')).body).toContain('nobody else has looked at');
    expect(w.items()).toHaveLength(1);
    await w.host.stop();
  });

  test('any other wish ends as before', async () => {
    const w = await world({}, 'Paint the lid');
    expect((await w.move('built')).status).toBe(200);
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });
});
