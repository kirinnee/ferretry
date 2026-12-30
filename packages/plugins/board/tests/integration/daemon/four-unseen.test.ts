import { describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import type { PrLink, Task } from '../../../contract/index.ts';
import { targetEvents } from '../../../daemon/lib/board/graph.ts';
import { UnreviewedAsks } from '../../../daemon/adapters/unreviewed-asks.ts';
import { ACCEPT, LEAVE_OPEN } from '../../../daemon/lib/work/no-review-service.ts';
import { onHisLeave } from '../../../daemon/lib/work/his-yes.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * The Board holds a lead back with nothing (the owner, 29 Dec 2026: "the board is really the ferret's tool"): over the real Board half, a lead moves a
 * task about sign-in, money, deleting or going live that nobody else looked at, and one whose plan nobody approved. What is missing stands in the
 * answer and in the story, never as a yes. A helper reports to its lead.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };
const TINY = { triage: triage({ size: 'tiny', quick: true }), spec: undefined };

/** What git answers in the ferret's folder: no git at all, unless a row says otherwise. */
const NO_GIT = { stdout: '', stderr: 'fatal: not a git repository', exitCode: 128 as number | null, signal: null };

const world = async (work: Record<string, unknown> = {}, title = 'Change the paint price', git = NO_GIT) => {
  /** Asks does not take a close while this is set; the words of each it took. */
  const away = { on: false, closed: [] as unknown[] };
  const base = await boot({
    store: new StubAsksV2Store(),
    through: view => {
      const whole = withAgendas(view);
      return new Proxy(whole, {
        get: (target, name) => {
          const value = Reflect.get(target, name) as unknown;
          if (typeof value !== 'function') return value;
          const call = (value as (...args: unknown[]) => unknown).bind(target);
          if (name !== 'closeIfRevision') return call;
          return async (...args: readonly [string, number, { note?: string }]) => {
            if (away.on) throw new Error('asks is away');
            away.closed.push(args[2].note);
            return await call(...args);
          };
        },
      });
    },
    // What was changed cannot be read, and the owner is asked all the same.
    spawn: () => ({ ...git }),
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
  /** The questions about its plan, by how they stand. */
  const asked = () =>
    base
      .everyAsk()
      .filter(ask => ask.raiseKey?.startsWith('board.spec:'))
      .map(ask => ask.state === 'open');
  return { ...base, id: made.id, write, move, items, press, stage, sweep, away, asked };
};

/** The question an older Board asked about such a task. */
const old = async (w: Awaited<ReturnType<typeof world>>): Promise<void> => {
  const task = (await w.store.get(w.id as never)) as Task;
  await new UnreviewedAsks(withAgendas(w.asks.view('board'))).raise(
    `no-review:${w.id}:v1:unseen:unread`,
    {
      task,
      topic: undefined,
      about: 'Needs your look',
      premise: 'Nobody else has looked at this yet.',
      context: '- It is about money.',
      whereWeAre: 'It waits at work until you accept it.',
      presses: [
        { id: ACCEPT, label: 'Accept it', detail: 'It moves to Built on your word.' },
        { id: LEAVE_OPEN, label: 'Leave it open', detail: 'Nothing moves.' },
      ],
      recommended: LEAVE_OPEN,
      why: 'Only the ferret that did it has seen it.',
      after: 'Accept moves the task to Built.',
    },
  );
};

describe('a lead moves its task, whatever is missing', () => {
  const story = async (w: Awaited<ReturnType<typeof world>>) =>
    JSON.stringify((await w.store.get(w.id as never))?.history);
  test('one of the four, nobody else looked: built, then done, and the owner is asked nothing', async () => {
    const w = await world();
    const built = await w.move('built');
    expect([built.status, built.body]).toEqual([200, expect.stringContaining('Moved without a look by anybody else.')]);
    expect(await w.stage()).toBe('built');
    expect((await w.move('done')).status).toBe(200);
    expect(await story(w)).toContain('moved without a look by anybody else');
    await w.sweep();
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('from its spec to done in ONE command, with no yes to the plan: done, said, and never a yes', async () => {
    const { approved: _yes, ...plan } = APPROVED_SPEC;
    const w = await world({ stage: 'spec', spec: plan });
    const done = await w.move('done');
    expect(done.status).toBe(200);
    expect(done.body).toContain('Moved without the owner’s yes to its plan');
    const task = await w.store.get(w.id as never);
    expect(task?.work.stage).toBe('done');
    expect(task?.work.spec?.approved).toBeUndefined();
    expect(targetEvents(task as Task).approved).toBe(false);
    expect(await story(w)).toContain('moved without the owner’s yes to its plan');
    await w.host.stop();
  });

  test('the question about its plan does not stay behind: it closes with the words, also when Asks was away, and is asked again at the plan', async () => {
    for (const away of [false, true]) {
      const { approved: _yes, ...plan } = APPROVED_SPEC;
      const w = await world({ stage: 'triage', spec: plan });
      expect((await w.move('spec')).status).toBe(200);
      expect(w.asked()).toEqual([true]);
      w.away.on = away;
      expect((await w.move('done')).status).toBe(200);
      expect(await w.stage()).toBe('done');
      if (away) {
        expect(w.asked()).toEqual([true]);
        w.away.on = false;
        await w.sweep();
      }
      expect(w.asked()).toEqual([false]);
      expect(w.away.closed).toEqual([expect.stringContaining('went on without your yes')]);
      expect((await w.move('spec')).status).toBe(200);
      expect(w.asked().filter(Boolean)).toHaveLength(1);
      expect((await w.store.get(w.id as never))?.work.spec?.approved).toBeUndefined();
      await w.host.stop();
    }
  });

  test('words it says the owner wrote are no leave: it moves, and the story says that they were not found', async () => {
    const w = await world({ stage: 'spec', spec: undefined });
    const moved = await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'work', reason: 'the owner said: "just do it, no plan"' },
      headers: as('ferret:f1'),
    });
    expect(moved.status).toBe(200);
    expect(moved.body).toContain('what the reason quotes was not found');
    const task = await w.store.get(w.id as never);
    expect(onHisLeave(task as Task)).toBe(false);
    expect(targetEvents(task as Task).approved).toBe(false);
    await w.host.stop();
  });

  test('no triage and no reason: it moves all the same, and both are named', async () => {
    const w = await world({ stage: 'triage', triage: undefined, spec: undefined });
    const moved = await w.host.request('POST', `/v1/board/tasks/${w.id}/stage`, {
      body: { stage: 'done' },
      headers: as('ferret:f1'),
    });
    expect(moved.status).toBe(200);
    for (const word of ['a triage', 'a reason', 'a plan the owner said yes to']) expect(moved.body).toContain(word);
    expect(await w.stage()).toBe('done');
    await w.host.stop();
  });

  test('git that never answers holds nothing back', async () => {
    const w = await world({}, undefined, { ...NO_GIT, stderr: '', exitCode: null });
    expect((await w.move('built')).status).toBe(200);
    await w.host.stop();
  });

  test('its done ends a tiny one of the four', async () => {
    const w = await world(TINY);
    await w.host.request('POST', `/v1/board/tasks/${w.id}`, { body: { action: 'focus' }, headers: as('ferret:f1') });
    await w.observe('ferret.done', { ferret: 'f1', message: 'the price is changed' });
    expect(await w.stage()).toBe('done');
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a done kept from before, whose pull request was closed unmerged: its lead ends it', async () => {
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
    expect((await w.move('done')).status).toBe(200);
    expect(await w.stage()).toBe('done');
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a question that stands open from before closes by itself, and nothing is taken for its answer', async () => {
    const w = await world();
    await old(w);
    expect(w.items().map(item => item.state)).toEqual(['open']);
    await w.sweep();
    expect(w.items().map(item => item.state)).not.toContain('open');
    expect(await w.stage()).toBe('work');
    await w.host.stop();
  });
});

describe('an old question that is answered before it closes', () => {
  test('Accept is the owner’s own act; a ferret’s answer is none; words reach its ferret and move nothing', async () => {
    const w = await world();
    await old(w);
    await w.press('accept', 'ferret:f1').catch(() => undefined);
    expect(await w.stage()).toBe('work');
    await w.host.stop();

    const his = await world();
    await old(his);
    await his.press('accept');
    const built = await his.store.get(his.id as never);
    expect(built?.work.stage).toBe('built');
    expect(built?.history.findLast(event => event.type === 'staged')?.actor).toMatchObject({ kind: 'owner' });
    await his.host.stop();

    const left = await world();
    await old(left);
    await left.press('leave-open', undefined, 'Show me the old price first.');
    expect(await left.stage()).toBe('work');
    await left.host.stop();
  });
});

describe('a helper that only holds the task', () => {
  test('reports: its move is refused with "tell your lead", its lead moves it, and its note is taken', async () => {
    const w = await world();
    for (const id of ['f2', 'f3']) w.ferrets.add({ id: ferretId(id), parent: ferretId('f1') });
    await w.write(() => ({ assignee: 'f2' }));
    const refused = await w.move('built', 'ferret:f2');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('Tell your lead');
    // A reviewer on the side holds nothing, and its note is taken all the same.
    for (const who of ['ferret:f2', 'ferret:f3']) {
      const noted = await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
        body: { action: 'note', text: 'I looked at it: it holds.' },
        headers: as(who),
      });
      expect([who, noted.status]).toEqual([who, 200]);
    }
    expect((await w.move('built', 'ferret:f3')).status).toBe(403);
    expect((await w.move('built')).status).toBe(200);
    await w.host.stop();
  });
});
