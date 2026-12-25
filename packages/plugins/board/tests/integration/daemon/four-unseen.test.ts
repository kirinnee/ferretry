import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import type { PrLink, Task } from '../../../contract/index.ts';
import { APPROVED_SPEC } from '../../support/work.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/**
 * With Loops switched off nobody but its own ferret looks at a task about sign-in, money, deleting or going live. So no way ends it but the
 * owner's own answer: over the real Board half, each way a ferret or the Board itself ends a task.
 */
const TOPIC = { ferret: 'f1', id: 'A7' };
const TINY = { triage: triage({ size: 'tiny', quick: true }), spec: undefined };

const world = async (work: Record<string, unknown> = {}, title = 'Change the paint price') => {
  const base = await boot({
    store: new StubAsksV2Store(),
    through: withAgendas,
    // No git at all: what was changed cannot be read, and the owner is asked all the same.
    spawn: () => ({ stdout: '', stderr: 'fatal: not a git repository', exitCode: 128, signal: null }),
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
  const press = async (choice: string, by?: string) => {
    const open = items().find(ask => ask.state === 'open');
    if (open === undefined) throw new Error('there is no open item');
    await base.ownerAnswer(open.id, choice, undefined, by);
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
    const w = await world({ kind: 'act' }, 'Delete the old backups');
    { const said = await w.move('done'); expect(`${String(said.status)} ${said.body}`).toStartWith('409'); }
    expect(w.items()).toHaveLength(1);
    expect(w.items()[0]?.context).toContain('It is about deleting something.');
    await w.press('accept');
    expect(await w.stage()).toBe('done');
    await w.host.stop();
  });

  test('a tiny one from before the update is held at done as well', async () => {
    const w = await world(TINY);
    { const said = await w.move('done'); expect(`${String(said.status)} ${said.body}`).toStartWith('409'); }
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
    { const said = await w.move('done'); expect(`${String(said.status)} ${said.body}`).toStartWith('409'); }
    expect(await w.stage()).toBe('work');
    await w.host.stop();
  });

  test('its ferret says done: nothing moves, and the owner is asked', async () => {
    const w = await world(TINY);
    // A stage move that is refused still says which task the ferret works on.
    await w.host.request('POST', `/v1/board/tasks/${w.id}/actions`, {
      body: { action: 'focus' },
      headers: as('ferret:f1'),
    });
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

  test('left open it stays, and the same work is not asked about again', async () => {
    const w = await world();
    await w.move('built');
    await w.press('leave-open');
    const again = await w.move('built');
    expect(again.status).toBe(409);
    expect(again.body).toContain('the owner has answered that already');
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
