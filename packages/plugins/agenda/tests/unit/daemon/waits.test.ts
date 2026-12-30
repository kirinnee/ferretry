/** Later until something happens: what may be waited for, what brings an item back and with which words, and every way a wait says nothing any more. */
import { describe, expect, test } from 'bun:test';
import type { AskFull, AskId } from '@ferretry/core-asks/contract/v2';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { type WaitsFile, WaitsFileSchema, WaitsSchema, WAITS_MAX } from '../../../contract/index.ts';
import type { BoardTaskFacts } from '../../../contract/others.ts';
import { boardWaits, ferretWaits } from '../../../daemon/adapters/wait-sources.ts';
import { ItemWaits, type WaitSource } from '../../../daemon/lib/waits.ts';

const START = '2027-03-01T17:00:00.000Z';
const LAST = '2027-03-08T17:00:00.000Z';
const URL_41 = 'https://github.com/octo/garden/pull/41';
const PULL = { kind: 'pull-merged', ref: `F12 ${URL_41}` } as const;
const DONE = { kind: 'task-done', ref: 'F12' } as const;
const RESTS = { kind: 'ferret-rests', ref: 'f1' } as const;

function world() {
  let now = Date.parse(START);
  let held: WaitsFile = { waits: [], backs: [] };
  let broken = false;
  const asks = new Map<string, Record<string, unknown>>();
  const warnings: string[] = [];
  const broughtBack: string[] = [];
  /** What a page would read at the moment the item comes back. */
  const readAtReturn: string[] = [];
  let stuck = false;
  const task = {
    id: 'F12',
    title: 'Water the garden',
    dropped: null as unknown,
    stage: 'building',
    pull: 'open' as string,
  };
  let boardOn = true;
  const ferret = { id: 'f1', name: 'Tal', state: 'working', stateAt: '2027-03-01T16:00:00.000Z' };
  let ferretThere = true;
  let purged = false;
  const iso = () => new Date(now).toISOString();
  const item = (id = 'A1', over: Record<string, unknown> = {}) => {
    asks.set(id, { id, type: 'agenda', state: 'open', from: 'f1', about: { kind: 'ferret', ref: 'f1' }, ...over });
    return id;
  };
  const sources: WaitSource[] = [
    boardWaits(() =>
      boardOn
        ? {
            card: async id =>
              id === 'F12' || id === 'F13'
                ? ({
                    id,
                    title: task.title,
                    dropped: task.dropped,
                    work: { stage: task.stage },
                    links: { prs: id === 'F12' ? [{ url: URL_41, number: 41, state: task.pull }] : [] },
                  } as BoardTaskFacts)
                : undefined,
          }
        : undefined,
    ),
    ferretWaits({
      get: async (id: string) => (ferretThere && id === 'f1' ? { ...ferret } : undefined),
      purgeDone: async () => purged,
    } as unknown as Pick<FerretsApi, 'get' | 'purgeDone'>),
  ];
  const waits = new ItemWaits({
    store: {
      read: async () => held,
      update: async change => {
        if (broken) throw new Error('the disk is full');
        held = WaitsFileSchema.parse(change(held));
      },
    },
    sources,
    // As Asks reads it: a time that has passed is no sleep any more.
    show: async id => {
      const ask = asks.get(id);
      if (ask === undefined) return undefined;
      const until = ask.snoozedUntil as string | undefined;
      const { snoozedUntil: _, ...rest } = ask;
      return (until !== undefined && Date.parse(until) > now ? ask : rest) as unknown as AskFull;
    },
    bringBack: async (ask, requestId) => {
      if (stuck) throw new Error('the store is busy');
      readAtReturn.push(...held.backs.map(back => back.said));
      broughtBack.push(`${ask.id} ${requestId}`);
      asks.set(ask.id, { ...asks.get(ask.id), snoozedUntil: undefined });
    },
    now: iso,
    warn: message => void warnings.push(message),
  });
  const later = (id: string, until = LAST) => asks.set(id, { ...asks.get(id), snoozedUntil: until });
  return {
    waits,
    task,
    ferret,
    item,
    later,
    asks,
    warnings,
    broughtBack,
    readAtReturn,
    stick: (on: boolean) => {
      stuck = on;
    },
    file: () => held,
    setFile: (next: WaitsFile) => {
      held = next;
    },
    breakDisk: (on: boolean) => {
      broken = on;
    },
    boardOff: () => {
      boardOn = false;
    },
    ferretGone: (byPurge: boolean) => {
      ferretThere = false;
      purged = byPurge;
    },
    pass: (ms: number) => {
      now += ms;
    },
    to: (at: string) => {
      now = Date.parse(at);
    },
    /** Put off with a wait, as the page does it: the wait, then its Later; and looked at once. */
    asleep: async (on: typeof PULL | typeof DONE | typeof RESTS, id = 'A1') => {
      item(id);
      await waits.put(id, on, LAST, ['F12']);
      later(id);
      await waits.look();
    },
  };
}
const said = (w: ReturnType<typeof world>): readonly string[] => w.file().backs.map(back => back.said);

describe('what an item can wait for', () => {
  test('only what it names and what can still happen: its task, that task’s open pull request, its working ferret', async () => {
    const w = world();
    w.item();
    expect((await w.waits.canWait('A1', ['F12'])).map(each => each.words)).toEqual([
      '“Water the garden” is done',
      'pull request 41 is merged',
      'Tal has finished or needs you',
    ]);
    expect((await w.waits.canWait('A1', [])).map(each => each.kind)).toEqual(['ferret-rests']);
    w.ferret.state = 'idle';
    expect(await w.waits.canWait('A1', [])).toEqual([]);
    w.task.pull = 'merged';
    expect((await w.waits.canWait('A1', ['F12'])).map(each => each.kind)).toEqual(['task-done']);
    w.task.stage = 'done';
    expect(await w.waits.canWait('A1', ['F12'])).toEqual([]);
  });

  test('a long title is cut, so the line stays one a phone can show', async () => {
    const w = world();
    w.item();
    w.task.title = 'Water every bed of the garden before the sun is over the wall';
    const [first] = await w.waits.canWait('A1', ['F12']);
    expect(first?.words).toBe('“Water every bed of the garden before the sun is…” is done');
  });

  test('where there is little room the end of the line is what counts: "its task is done", and the number only where there are two', async () => {
    const w = world();
    w.item();
    expect((await w.waits.canWait('A1', ['F12'])).map(each => each.short)).toEqual([
      'its task is done',
      'PR 41 is merged',
      'its ferret rests',
    ]);
    expect((await w.waits.canWait('A1', ['F13', 'F12'])).map(each => each.short)).toEqual([
      '&F13 is done',
      '&F12 is done',
      'PR 41 is merged',
    ]);
    // Beside it on a phone's row stand the ferret's name and the time: a longer line pushes both out (seen at 390).
    for (const { short } of await w.waits.canWait('A1', ['F12'])) expect(short.length).toBeLessThanOrEqual(20);
    await w.waits.put('A1', DONE, LAST, ['F12']);
    w.later('A1');
    expect((await w.waits.list()).waits[0]?.on).toMatchObject({
      short: 'its task is done',
      words: '“Water the garden” is done',
    });
  });

  test('the item’s own task is known without being named, and a task nobody knows offers nothing', async () => {
    const w = world();
    w.item('A1', { about: { kind: 'task', ref: 'F12' }, from: undefined });
    expect((await w.waits.canWait('A1', ['F12', 'F99'])).map(each => each.kind)).toEqual(['task-done', 'pull-merged']);
  });

  test('nothing for a Request, a notice, a topic and a closed item; one that is not there is not found', async () => {
    const w = world();
    for (const over of [{ request: 'own' }, { type: 'notice' }, { type: 'topic' }, { state: 'answered' }]) {
      w.item('A1', over);
      expect(await w.waits.canWait('A1', ['F12'])).toEqual([]);
    }
    await expect(w.waits.canWait('A9', [])).rejects.toThrow('no ask A9');
    await expect(w.waits.canWait('nonsense', [])).rejects.toThrow('no ask nonsense');
  });

  test('with the Board off, or its read failing, the ferret alone is offered', async () => {
    const w = world();
    w.item();
    w.boardOff();
    expect((await w.waits.canWait('A1', ['F12'])).map(each => each.kind)).toEqual(['ferret-rests']);
  });

  test('what is not offered is refused, and so is a last time that has passed', async () => {
    const w = world();
    w.item();
    await expect(w.waits.put('A1', { kind: 'task-done', ref: 'F99' }, LAST, ['F12'])).rejects.toThrow(
      'cannot wait for that',
    );
    await expect(w.waits.put('A1', DONE, START, ['F12'])).rejects.toThrow('has passed');
    expect(w.file().waits).toEqual([]);
  });
});

describe('it happened', () => {
  test('a merge brings the item back once, by the owner’s own act, and says why', async () => {
    const w = world();
    await w.asleep(PULL);
    expect((await w.waits.list()).waits.map(each => each.on.words)).toEqual(['pull request 41 is merged']);
    await w.waits.look();
    expect(w.broughtBack).toEqual([]);
    w.task.pull = 'merged';
    await w.waits.look();
    await w.waits.look();
    expect(w.broughtBack).toEqual([`A1 agenda-wait:A1:${START}`]);
    expect(said(w)).toEqual(['Back: pull request 41 was merged.']);
    expect(w.file().waits).toEqual([]);
    expect(WaitsSchema.parse(await w.waits.list()).waits).toEqual([]);
  });

  test('a task that is done, and a ferret that ended its turn, also when it works again by now', async () => {
    const w = world();
    await w.asleep(DONE);
    w.task.stage = 'done';
    await w.waits.look();
    expect(said(w)).toEqual(['Back: “Water the garden” is done.']);

    const again = world();
    await again.asleep(RESTS);
    again.pass(60_000);
    again.ferret.stateAt = '2027-03-01T17:00:30.000Z';
    await again.waits.look();
    expect(said(again)).toEqual(['Back: Tal has finished or needs you.']);

    const stopped = world();
    await stopped.asleep(RESTS);
    stopped.ferret.state = 'stopped';
    await stopped.waits.look();
    expect(said(stopped)).toEqual(['Back: Tal has stopped.']);
  });

  test('what happened between the look and the write is seen: it counts from before the look', async () => {
    const w = world();
    await w.asleep(RESTS);
    expect(w.file().waits[0]?.since).toBe(START as never);
  });
});

describe('it can never happen', () => {
  test('a pull request closed without a merge, a task that was dropped, a ferret that was deleted: back at once, with the reason', async () => {
    const closed = world();
    await closed.asleep(PULL);
    closed.task.pull = 'closed';
    await closed.waits.look();
    expect(said(closed)).toEqual(['Back: pull request 41 was closed without a merge.']);

    const dropped = world();
    await dropped.asleep(DONE);
    dropped.task.dropped = { at: START };
    await dropped.waits.look();
    expect(said(dropped)).toEqual(['Back: “Water the garden” was ended without being done.']);

    const deleted = world();
    await deleted.asleep(RESTS);
    deleted.ferretGone(true);
    await deleted.waits.look();
    expect(said(deleted)).toEqual(['Back: the ferret was deleted.']);
  });
});

describe('nobody can say', () => {
  test('silence is neither yes nor never: the item sleeps on to its last time, and says so then', async () => {
    const w = world();
    await w.asleep(PULL);
    w.boardOff();
    await w.waits.look();
    expect(w.broughtBack).toEqual([]);
    w.to(LAST);
    await w.waits.look();
    expect(w.broughtBack).toEqual([]);
    expect(said(w)).toEqual([
      'Back at its last time. It waited until pull request 41 is merged; whether that has happened is not known.',
    ]);
  });

  test('GitHub not read yet, and a ferret whose record is not there but was not deleted, say nothing', async () => {
    const w = world();
    await w.asleep(PULL);
    w.task.pull = 'unknown';
    await w.waits.look();
    const ferret = world();
    await ferret.asleep(RESTS);
    ferret.ferretGone(false);
    await ferret.waits.look();
    expect([...w.broughtBack, ...ferret.broughtBack]).toEqual([]);
  });
});

describe('the last time', () => {
  test('it comes first: the item is back by its Later, and the page says that it has not happened yet', async () => {
    const w = world();
    await w.asleep(PULL);
    w.to(LAST);
    await w.waits.look();
    expect(said(w)).toEqual([
      'Back at its last time. It waited until pull request 41 is merged; that has not happened yet.',
    ]);
    expect(w.file().waits).toEqual([]);
  });

  test('both while the computer was off: what happened is said, not the time', async () => {
    const w = world();
    await w.asleep(PULL);
    w.task.pull = 'merged';
    w.to('2027-03-09T17:00:00.000Z');
    await w.waits.look();
    expect(said(w)).toEqual(['Back: pull request 41 was merged.']);
  });
});

describe('a wait that says nothing any more', () => {
  test('brought back by hand, put off again to another time, answered: the row goes, and nothing is said', async () => {
    for (const act of ['back', 'again', 'answered'] as const) {
      const w = world();
      await w.asleep(PULL);
      if (act === 'back') w.asks.set('A1', { ...w.asks.get('A1'), snoozedUntil: undefined });
      if (act === 'again') w.later('A1', '2027-03-03T17:00:00.000Z');
      if (act === 'answered') w.asks.set('A1', { ...w.asks.get('A1'), state: 'answered' });
      if (act !== 'answered') expect((await w.waits.list()).waits).toEqual([]);
      w.task.pull = 'merged';
      await w.waits.look();
      expect(w.file()).toEqual({ waits: [], backs: [] });
      expect(w.broughtBack).toEqual([]);
    }
  });

  test('its Later is still on the way from a device: the row waits a day for it, then goes', async () => {
    const w = world();
    w.item();
    await w.waits.put('A1', PULL, LAST, ['F12']);
    await w.waits.look();
    expect(w.file().waits).toHaveLength(1);
    expect((await w.waits.list()).waits).toEqual([]);
    w.pass(86_400_001);
    await w.waits.look();
    expect(w.file()).toEqual({ waits: [], backs: [] });
  });

  test('a new wait takes the old reason away; an old wait the item sleeps with stays until the new Later is there', async () => {
    const w = world();
    await w.asleep(PULL);
    const next = '2027-03-10T17:00:00.000Z';
    await w.waits.put('A1', DONE, next, ['F12']);
    expect(w.file().waits.map(row => row.on.kind)).toEqual(['pull-merged', 'task-done']);
    w.later('A1', next);
    await w.waits.look();
    expect(w.file().waits.map(row => row.on.kind)).toEqual(['task-done']);
    w.task.stage = 'done';
    await w.waits.look();
    expect(said(w)).toHaveLength(1);
    w.task.stage = 'building';
    await w.waits.put('A1', DONE, next, ['F12']);
    expect(said(w)).toEqual([]);
  });
});

describe('trouble', () => {
  test('the reason stands before the item is back, and an item that could not be brought back is tried again, said once', async () => {
    const w = world();
    await w.asleep(PULL);
    w.task.pull = 'merged';
    w.stick(true);
    await w.waits.look();
    expect(w.broughtBack).toEqual([]);
    expect(w.file().waits).toHaveLength(1);
    w.stick(false);
    await w.waits.look();
    expect(w.broughtBack).toHaveLength(1);
    expect(w.readAtReturn).toEqual(['Back: pull request 41 was merged.']);
    expect(said(w)).toEqual(['Back: pull request 41 was merged.']);
    expect(w.file().waits).toEqual([]);
  });

  test('a row that fails is looked at again and never keeps the next from coming back', async () => {
    const w = world();
    await w.asleep(PULL);
    await w.asleep(DONE, 'A2');
    w.task.pull = 'merged';
    w.breakDisk(true);
    await w.waits.look();
    expect(w.warnings[0]).toContain('A1');
    w.breakDisk(false);
    w.task.stage = 'done';
    await w.waits.look();
    expect(said(w)).toContain('Back: “Water the garden” is done.');
  });

  test('no more than the bound at once, said in words', async () => {
    const w = world();
    w.item();
    const row = {
      ask: 'A1' as AskId,
      on: { ...PULL, words: 'pull request 41 is merged', short: 'pull request 41 is merged' },
      since: START as never,
    };
    w.setFile({
      waits: Array.from({ length: WAITS_MAX }, (_, at) => ({
        ...row,
        ask: `A${String(at + 2)}` as AskId,
        until: LAST as never,
      })),
      backs: [],
    });
    await expect(w.waits.put('A1', PULL, LAST, ['F12'])).rejects.toThrow('200 items wait');
  });

  test('a page reads a kind it does not know as words, never as a refused list', () => {
    const wait = {
      ask: 'A1',
      on: { kind: 'moon-is-full', ref: 'x', words: 'the moon is full', short: 'the moon is full' },
      until: LAST,
      more: 1,
    };
    expect(WaitsSchema.parse({ waits: [wait], backs: [] }).waits[0]?.on.words).toBe('the moon is full');
  });
});
