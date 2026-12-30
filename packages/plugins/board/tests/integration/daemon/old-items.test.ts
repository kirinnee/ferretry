import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { OldItems } from '../../../daemon/adapters/old-items.ts';
import { boardTask } from '../../support/board.ts';
import { type OldItem, raiseOld } from '../../support/old-item.ts';

/** What the Board raised before it stopped, over Asks' own stand-in: it stands on its task, and then the item goes, by the machine. */
const F1 = boardTask({ id: 'F1' as never, title: 'Green badge', owner: 'nova' as never });
const GONE = boardTask({ id: 'F2' as never, dropped: { reason: 'x', at: '2026-10-30T10:00:00.000Z' } as never });
const world = () => {
  const store = new StubAsksV2Store();
  const view = withAgendas(store.view('board'));
  const now = { fails: false, talk: new Map<string, number>() };
  const did: string[] = [];
  const put: string[][] = [];
  const warned: string[] = [];
  /** What the real Asks reads back of an item; the stand-in keeps none. */
  const kept = new Map<string, object>();
  const away = new Set<string>();
  const raise = async (entry: string, item: OldItem): Promise<string> => {
    const asks = {
      raiseAgenda: async (input: { agenda: object }, meta: never) => {
        const id = (await view.raiseAgenda?.(input as never, meta)) as string;
        kept.set(id, input.agenda);
        return id;
      },
    };
    return await raiseOld(asks as never, entry, item);
  };
  const items = new OldItems({
    asks: {
      find: async query => await view.find(query),
      show: async ref => await view.show(ref),
      readAgenda: async ref => {
        const agenda = away.has(ref) ? undefined : kept.get(ref);
        return (agenda === undefined ? undefined : { agenda, talk: now.talk.get(ref) ?? 0 }) as never;
      },
      close: async (ref, input, meta) => {
        did.push(`close ${ref} ${input.reason}`);
        return await view.close(ref, input, meta);
      },
    },
    get: async id => [F1, GONE].find(task => task.id === id),
    put: async (task, line, toRead, key) => {
      if (now.fails) throw new Error('the board is busy');
      did.push(`put ${task}`);
      put.push([line, toRead, key]);
    },
    warn: message => void warned.push(message),
  });
  const stands = async () => (await view.find({ state: ['open'] })).rows.length;
  return {
    items,
    did,
    put,
    warned,
    now,
    stands,
    raise,
    hidden: () => [...away],
    hide: (id: string, is: boolean) => void (is ? away.add(id) : away.delete(id)),
  };
};

describe('an item the Board raised before it stopped', () => {
  test('is put on its task whole first, then closed, once, whatever its kind; what is told again anyway is only closed', async () => {
    const w = world();
    for (const [entry, title] of [
      ['result:F1:1', 'Done: the badge'],
      ['built-first:F1:before', 'Nobody looked at the badge'],
      ['lead-line:F1:v1:warden:n1', 'Nova has stopped'],
    ] as const)
      await w.raise(entry, { task: F1, title, context: 'Nova says: it is green.', after: 'Read it.' });
    await w.raise('not-shown:A9:n1', { task: F1 });
    await w.items.look();
    await w.items.look();
    expect(await w.stands()).toBe(0);
    expect(w.put.map(([line]) => line)).toEqual(['Done: the badge', 'Nobody looked at the badge', 'Nova has stopped']);
    // What its Got it does is not said: there is none on the task. The way on from a ferret that stopped is.
    expect(w.put[0]?.[1]).toBe('It is finished.\n\nNova says: it is green.');
    expect(w.put[2]?.[1]).toBe('It is finished.\n\nNova says: it is green.\n\nRead it.');
    expect(w.did.map(each => each.split(' ')[0])).toEqual(['put', 'close', 'put', 'close', 'put', 'close', 'close']);
    expect(w.did.filter(each => each.startsWith('close')).every(each => each.endsWith('superseded'))).toBe(true);
    expect(w.warned).toEqual([]);
  });

  test('stays when the owner wrote on it, and so does every question for a yes, for money and how a topic runs', async () => {
    const w = world();
    const talked = await w.raise('result:F1:1', { task: F1 });
    w.now.talk.set(talked, 1);
    for (const entry of ['spec:F1:v1', 'design:F1:v1', 'autonomy:A7', 'day-limit:2026-10-30:n1'])
      await w.raise(entry, { task: F1 });
    await w.items.look();
    expect(await w.stands()).toBe(5);
    expect(w.did).toEqual([]);
  });

  test('says what its presses did, and leaves nothing on a task that was dropped', async () => {
    const w = world();
    const presses = [
      { id: 'commit-it', label: 'Commit it', detail: 'x' },
      { id: 'leave-it', label: 'Leave it', detail: 'x' },
    ];
    await w.raise('result:F1:1', { task: F1, presses, after: 'It is told what you pressed.' });
    await w.raise('result:F2:1', { task: GONE });
    await w.items.look();
    expect(await w.stands()).toBe(0);
    expect(w.put).toHaveLength(1);
    expect(w.put[0]?.[1]).toEndWith('Write its ferret what you want done.');
  });

  test('stays while it cannot be read, whatever its kind, and goes once it can', async () => {
    const w = world();
    for (const entry of ['result:F1:1', 'not-shown:A9:n1'])
      w.hide(await w.raise(entry, { task: F1, title: 'Done: the badge' }), true);
    await w.items.look();
    expect([await w.stands(), w.did]).toEqual([2, []]);
    for (const id of w.hidden()) w.hide(id, false);
    await w.items.look();
    expect([await w.stands(), w.put.length]).toEqual([0, 1]);
  });

  test('keeps standing while it cannot be put on the task, and goes at a later look', async () => {
    const w = world();
    await w.raise('result:F1:1', { task: F1 });
    w.now.fails = true;
    await w.items.look();
    expect([await w.stands(), w.did, w.warned.length]).toEqual([1, [], 1]);
    w.now.fails = false;
    await w.items.look();
    expect([await w.stands(), w.put.length]).toEqual([0, 1]);
  });
});
