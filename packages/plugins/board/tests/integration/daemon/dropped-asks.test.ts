import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { requiredSections, type Task, type TaskId, triageDepth, workSpecOf } from '../../../contract/index.ts';
import { DroppedAsks } from '../../../daemon/adapters/dropped-asks.ts';
import { boardTask } from '../../support/board.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A task that is dropped while its plan waits for the owner's yes, over the real Board half: what is still asked about it. */
const SPEC = [
  '# Spec',
  ...requiredSections('make', triageDepth(triage())).flatMap(name => [
    `## ${name}`,
    name === 'Decisions' ? '- as it was [rule]' : 'said',
    '',
  ]),
  '## Fits with the open work',
  '- nothing fits: these tests are about something else',
  '',
].join('\n');
const LEAD = 'f1';
const WHY = 'No, keep them after all.';

const quiet: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const each of quiet.splice(0)) each.mockRestore();
});

interface Asked {
  readonly state: string;
  readonly reason: string | undefined;
}
const world = async () => {
  const base = await boot({ store: new StubAsksV2Store(), through: withAgendas });
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const post = async (path: string, body: object, who = 'owner') => {
    const answer = await base.host.request('POST', path, { body, headers: as(who) });
    expect(answer.status === 200 ? 'ok' : answer.body).toBe('ok');
  };
  /** A task of the lead at its spec, whose plan waits for the owner. */
  const waiting = async (): Promise<string> => {
    const { id } = await makeTask(base.host);
    await base.store.write(id as never, async current => ({
      task: {
        ...(current as object),
        owner: LEAD,
        work: { kind: 'make', stage: 'spec', triage: triage(), topic: { ferret: LEAD, id: 'A7' } },
      } as never,
      result: undefined,
    }));
    const sent = await base.host.request('PUT', `/v1/board/tasks/${id}/spec`, {
      body: { markdown: SPEC },
      headers: as('owner'),
    });
    expect(sent.status === 200 ? 'ok' : sent.body).toBe('ok');
    return id;
  };
  const asked = (id: string): Asked[] =>
    base
      .everyAsk()
      .filter(ask => ask.raiseKey?.startsWith(`board.spec:${id}:`) === true)
      .map(ask => ({ state: ask.state, reason: ask.closeReason }));
  const drop = async (id: string, who = 'owner') =>
    await post(`/v1/board/tasks/${id}`, { action: 'drop', reason: WHY }, who);
  return { ...base, post, waiting, asked, drop };
};
const OPEN: Asked = { state: 'open', reason: undefined };
const GONE: Asked = { state: 'dismissed', reason: 'superseded' };

describe('a task dropped while its plan waits for the yes', () => {
  test.each(['owner', `ferret:${LEAD}`])('its question goes, dropped by %s; another task’s stays', async who => {
    const w = await world();
    const [gone, stays] = [await w.waiting(), await w.waiting()];
    expect([w.asked(gone), w.asked(stays)]).toEqual([[OPEN], [OPEN]]);

    await w.drop(gone, who);

    expect(w.asked(gone)).toEqual([GONE]);
    expect(w.asked(stays)).toEqual([OPEN]);
  });

  test('its ferret, which dropped it, brings it back to its plan: the owner is asked again, once', async () => {
    const w = await world();
    const id = await w.waiting();
    await w.drop(id, `ferret:${LEAD}`);

    await w.post(
      `/v1/board/tasks/${id}/stage`,
      { stage: 'spec', reason: 'the owner wants it after all' },
      `ferret:${LEAD}`,
    );

    expect(w.asked(id).map(each => each.state)).toEqual(['dismissed', 'open']);
  });

  test.each([
    ['owner', 'owner'],
    ['owner', `ferret:${LEAD}`],
    [`ferret:${LEAD}`, 'owner'],
  ])('dropped by %s, no route brings it back for %s, so nothing is left unasked', async (dropper, who) => {
    const w = await world();
    const id = await w.waiting();
    await w.drop(id, dropper);

    const answer = await w.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage: 'spec', reason: 'after all' },
      headers: as(who),
    });

    expect(answer.status).toBe(400);
    expect(answer.body).toContain(
      who === 'owner' ? `bring it back first (fy task bring-back ${id})` : 'only the owner brings it back',
    );
    expect((await w.store.get(id as never))?.work?.stage).toBe('dropped');
    expect(w.asked(id)).toEqual([GONE]);
  });

  test.each(['owner', `ferret:${LEAD}`])(
    'dropped by %s, a person brings it back: at its plan again, and asked again, once',
    async who => {
      const w = await world();
      const id = await w.waiting();
      await w.drop(id, who);

      const bring = async (by: string) =>
        await w.host.request('POST', `/v1/board/tasks/${id}`, { body: { action: 'bring-back' }, headers: as(by) });
      // What the owner dropped, only the owner brings back; what a ferret dropped, that ferret brings back too (the next row).
      if (who === 'owner') {
        const refused = await bring(`ferret:${LEAD}`);
        expect([refused.status, refused.body]).toEqual([403, expect.stringContaining('only the owner brings it back')]);
        expect(w.asked(id)).toEqual([GONE]);
      }

      expect((await bring('owner')).status).toBe(200);
      expect((await w.store.get(id as never))?.work?.stage).toBe('spec');
      expect(w.asked(id)).toEqual([GONE, OPEN]);

      const twice = await bring('owner');
      expect([twice.status, twice.body]).toEqual([400, expect.stringContaining('is not dropped')]);
      expect(w.asked(id)).toEqual([GONE, OPEN]);
    },
  );

  test('the ferret that dropped it brings it back after thirty notes pushed the drop out of its story, and another ferret is refused by name', async () => {
    const w = await world();
    const id = await w.waiting();
    await w.drop(id, `ferret:${LEAD}`);
    for (let note = 0; note < 30; note += 1)
      await w.post(`/v1/board/tasks/${id}`, { action: 'note', text: `later note ${String(note)}` }, 'owner');
    // The story is a window now; who dropped it is kept beside the drop.
    expect(await w.store.droppedBy(id as never)).toMatchObject({ kind: 'ferret', ferret: LEAD });
    const bring = async (by: string) =>
      await w.host.request('POST', `/v1/board/tasks/${id}`, { body: { action: 'bring-back' }, headers: as(by) });

    const refused = await bring('ferret:somebody-else');
    expect([refused.status, refused.body]).toEqual([403, expect.stringContaining('was dropped by')]);
    expect((await bring(`ferret:${LEAD}`)).status).toBe(200);
    expect((await w.store.get(id as never))?.dropped).toBeNull();
    // A second drop by another is recorded anew: the first one never speaks for it.
    await w.drop(id, 'owner');
    expect(await w.store.droppedBy(id as never)).toMatchObject({ kind: 'owner' });
    expect((await bring(`ferret:${LEAD}`)).status).toBe(403);
  });

  test('a question that outlived its task goes after the next start, and one of a task that stands is left', async () => {
    const w = await world();
    const [gone, stays] = [await w.waiting(), await w.waiting()];
    const lost = spyOn(DroppedAsks.prototype, 'over').mockImplementation(async () => undefined);
    quiet.push(lost);
    await w.drop(gone);
    lost.mockRestore();
    expect(w.asked(gone)).toEqual([OPEN]);

    await w.host.runJob('board-dropped-asks');

    expect(w.asked(gone)).toEqual([GONE]);
    expect(w.asked(stays)).toEqual([OPEN]);
  });
});

describe('the questions a dropped task leaves', () => {
  const dropped = (): Task =>
    boardTask({ id: 'F3' as TaskId, dropped: { reason: WHY, at: '2027-01-15T09:00:00.000Z' } });
  const row = (id: string) => ({ id }) as never;
  /** Asks with one open question under each of the board's keys; every close is kept. */
  const played = (open: Readonly<Record<string, string>>, fails?: string) => {
    const closed: { id: string; at: number }[] = [];
    const warned: string[] = [];
    let down = fails;
    const asks = {
      find: async ({ keyPrefix = '' }: { keyPrefix?: string }) => {
        if (down !== undefined) throw new Error(down);
        return {
          rows: Object.keys(open)
            .filter(id => open[id]?.startsWith(keyPrefix) === true)
            .map(row),
          next: null,
        };
      },
      show: async (id: string) => (id === 'A9' ? undefined : { id, version: 4, raiseKey: open[id] }),
      closeIfRevision: async (id: string, at: number) => {
        closed.push({ id, at });
        return { consumed: true };
      },
    };
    const service = (task: Task | undefined) =>
      new DroppedAsks(
        asks as never,
        async () => task,
        message => void warned.push(message),
      );
    const back = () => {
      down = undefined;
    };
    return { service, closed, warned, back };
  };

  test('its design goes with its plan, by the version that was read; one that is gone meanwhile is passed over', async () => {
    const { service, closed } = played({
      A1: 'board.spec:F3:v1',
      A2: 'board.design:F3:v2',
      A3: 'board.spec:F31:v1',
      A9: 'board.design:F3:v1',
    });
    await service(dropped()).over(dropped());
    expect(closed).toEqual([
      { id: 'A1', at: 4 },
      { id: 'A2', at: 4 },
    ]);
  });

  test('a task that went back to its plan in the moment before the close keeps its question', async () => {
    const { service, closed } = played({ A1: 'board.spec:F3:v1' });
    await service(boardTask({ id: 'F3' as TaskId })).over(dropped());
    expect(closed).toEqual([]);
  });

  test('a task that went on past a plan without a yes: the question about the plan goes, its design keeps its own', async () => {
    const { service, closed } = played({ A1: 'board.spec:F3:v1', A2: 'board.design:F3:v1' });
    const work = { kind: 'make', stage: 'work', spec: workSpecOf({ version: 1, markdown: '## Goal\n\nit is said\n' }) };
    const past = boardTask({ id: 'F3' as TaskId, work: work as never });
    await service(past).over(past);
    expect(closed).toEqual([{ id: 'A1', at: 4 }]);
  });

  test('a task back at its plan right after the look took its question: the same look asks again', async () => {
    const at = (stage: string): Task => {
      const work = { kind: 'make', stage, spec: workSpecOf({ version: 1, markdown: '## Goal\n\nit is said\n' }) };
      return boardTask({ id: 'F3' as TaskId, work: work as never });
    };
    let task = at('spec');
    let note: string | undefined;
    const asked: string[] = [];
    const row = () => ({ id: 'A1', state: note === undefined ? 'open' : 'dismissed', version: 1 });
    const asks = {
      find: async ({ keyPrefix, state }: { keyPrefix: string; state: readonly string[] }) => ({
        rows: 'board.spec:F3:v1'.startsWith(keyPrefix) && state.includes(row().state) ? [row()] : [],
      }),
      show: async () => ({ ...row(), raiseKey: 'board.spec:F3:v1', closeNote: note }),
      closeIfRevision: async (_id: string, _at: number, why: { note: string }) => {
        note = why.note;
        // Its lead puts it back at its plan in this very moment.
        task = at('spec');
        return { consumed: true };
      },
    };
    const service = new DroppedAsks(
      asks as never,
      async () => task,
      message => expect(message).toBe(''),
      {
        waiting: async () => (task.work.stage === 'spec' ? [task] : []),
        ask: async id => void asked.push(id),
      },
    );
    await service.look();
    expect([note, asked]).toEqual([undefined, []]);
    task = at('parked');
    await service.look();
    expect(note).toContain('put aside');
    expect(asked).toEqual(['F3']);
  });

  test('a task that stands, or is not there, keeps its question', async () => {
    const { service, closed } = played({ A1: 'board.spec:F3:v1', A9: 'board.design:F3:v1' });
    await service(undefined).over(boardTask({ id: 'F3' as TaskId }));
    await service(undefined).look();
    await service(boardTask({ id: 'F3' as TaskId })).look();
    expect(closed).toEqual([]);
  });

  test('Asks that cannot be read at the look: it says so and tries again the next time', async () => {
    const { service, warned } = played({}, 'asks is down');
    await service(undefined).look();
    expect(warned).toEqual(['the questions nobody can answer any more were not looked at: Error: asks is down']);
  });

  test('Asks that cannot be read never undoes the drop: the log says the question stays', async () => {
    const { service, warned } = played({}, 'asks is down');
    await service(undefined).over(dropped());
    expect(warned).toEqual(['the questions about &F3, which is over, stay open: Error: asks is down']);
  });

  test('a look while Asks cannot be read breaks nothing and is told to the log; the next one takes the question back', async () => {
    const { service, closed, warned, back } = played({ A1: 'board.spec:F3:v1' }, 'asks is down');
    await service(dropped()).look();
    expect(warned).toEqual(['the questions nobody can answer any more were not looked at: Error: asks is down']);
    expect(closed).toEqual([]);

    back();
    await service(dropped()).look();
    expect(closed).toEqual([{ id: 'A1', at: 4 }]);
    expect(warned).toHaveLength(1);
  });
});
