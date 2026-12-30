import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { OldItems } from '../../../daemon/adapters/old-items.ts';
import { boardTask } from '../../support/board.ts';
import { raiseOld } from '../../support/old-item.ts';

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
  const items = new OldItems({
    asks: {
      find: async query => await view.find(query),
      show: async ref => await view.show(ref),
      readAgenda: async ref => {
        const read = await view.readAgenda?.(ref);
        const talk = now.talk.get(ref);
        return read === undefined || talk === undefined ? read : { ...read, talk };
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
  return { view, items, did, put, warned, now, stands };
};

describe('an item the Board raised before it stopped', () => {
  test('is put on its task whole first, then closed, once, whatever its kind; what is told again anyway is only closed', async () => {
    const w = world();
    for (const entry of ['result:F1:1', 'built-first:F1:before', 'lead-line:F1:v1:warden:n1'])
      await raiseOld(w.view, entry, { task: F1, title: `About ${entry}`, context: 'Nova says: it is green.', after: 'Read it.' });
    await raiseOld(w.view, 'not-shown:A9:n1', { task: F1 });
    await w.items.look();
    await w.items.look();
    expect(await w.stands()).toBe(0);
    expect(w.put.map(([line]) => line)).toEqual([
      'About result:F1:1',
      'About built-first:F1:before',
      'About lead-line:F1:v1:warden:n1',
    ]);
    expect(w.put[0]?.[1]).toBe('It is finished.\n\nNova says: it is green.\n\nRead it.');
    expect(w.did.map(each => each.split(' ')[0])).toEqual(['put', 'close', 'put', 'close', 'put', 'close', 'close']);
    expect(w.did.filter(each => each.startsWith('close')).every(each => each.endsWith('superseded'))).toBe(true);
    expect(w.warned).toEqual([]);
  });

  test('stays when the owner wrote on it, and so does every question for a yes, for money and how a topic runs', async () => {
    const w = world();
    const talked = await raiseOld(w.view, 'result:F1:1', { task: F1 });
    w.now.talk.set(talked, 1);
    for (const entry of ['spec:F1:v1', 'design:F1:v1', 'autonomy:A7', 'day-limit:2026-10-30:n1'])
      await raiseOld(w.view, entry, { task: F1 });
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
    await raiseOld(w.view, 'result:F1:1', { task: F1, presses, after: 'It is told what you pressed.' });
    await raiseOld(w.view, 'result:F2:1', { task: GONE });
    await w.items.look();
    expect(await w.stands()).toBe(0);
    expect(w.put).toHaveLength(1);
    expect(w.put[0]?.[1]).toEndWith('Write its ferret what you want done.');
  });

  test('keeps standing while it cannot be put on the task, and goes at a later look', async () => {
    const w = world();
    await raiseOld(w.view, 'result:F1:1', { task: F1 });
    w.now.fails = true;
    await w.items.look();
    expect([await w.stands(), w.did, w.warned.length]).toEqual([1, [], 1]);
    w.now.fails = false;
    await w.items.look();
    expect([await w.stands(), w.put.length]).toEqual([0, 1]);
  });
});
