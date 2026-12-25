import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import half from '../../../app/index.ts';
import { proseWords, spaceOf } from '../../../app/words.ts';

const settle = async () => await Bun.sleep(0);
const rig = (answers: (() => unknown)[]) => {
  const asked: unknown[] = [];
  const client = {
    call: async (_route: string, init: { params: unknown }) => {
      asked.push(init.params);
      return (answers.shift() ?? (() => ({ words: [] })))();
    },
  } as unknown as PluginClient;
  return { asked, words: proseWords(client) };
};
const said = (meaning: string) => () => ({ words: [{ term: 'NAS', aliases: ['NASes'], meaning, from: 'item' }] });

describe('the words of a shown text', () => {
  test('are read once for a page of many texts, and each says where it is explained', async () => {
    const { asked, words } = rig([said('The disk')]);
    let told = 0;
    const stop = [1, 2, 3].map(() => words.watch({ item: 'A1' }, () => (told += 1)));
    expect(words.read({ item: 'A1' })).toEqual([]);
    await settle();
    expect(asked).toEqual([{ kind: 'item', id: 'A1' }]);
    expect(words.read({ item: 'A1' })).toEqual([
      { term: 'NAS', aliases: ['NASes'], meaning: 'The disk', from: 'From this item' },
    ]);
    expect(told).toBe(3);
    for (const each of stop) each();
  });

  test('stay the same list until one changes: a rewrite reads again and tells nobody when the words are equal', async () => {
    const { asked, words } = rig([said('The disk'), said('The disk'), said('Another')]);
    let told = 0;
    words.watch({ item: 'A1', stamp: '1' }, () => (told += 1));
    await settle();
    const first = words.read({ item: 'A1' });
    words.watch({ item: 'A1', stamp: '2' }, () => undefined);
    await settle();
    expect([asked.length, told, words.read({ item: 'A1' }) === first]).toEqual([2, 1, true]);
    words.watch({ item: 'A1', stamp: '3' }, () => undefined);
    await settle();
    expect([told, words.read({ item: 'A1' })[0]?.meaning]).toEqual([2, 'Another']);
  });

  test('a read that fails leaves the text plain, or with the words it had', async () => {
    const lost = () => {
      throw new Error('offline');
    };
    const { words } = rig([lost, said('The disk'), lost]);
    words.watch({ item: 'A1' }, () => undefined)();
    await settle();
    expect(words.read({ item: 'A1' })).toEqual([]);
    words.watch({ item: 'A1' }, () => undefined)();
    await settle();
    words.watch({ item: 'A1' }, () => undefined);
    await settle();
    expect(words.read({ item: 'A1' })).toHaveLength(1);
  });

  test('a text that names no place asks nothing, and closed pages are forgotten after fifty', async () => {
    const { asked, words } = rig(Array.from({ length: 80 }, () => said('m')));
    words.watch({}, () => undefined)();
    expect([asked.length, words.read({})]).toEqual([0, []]);
    for (let n = 1; n <= 60; n += 1) {
      const stop = words.watch({ topic: `A${n}` }, () => undefined);
      await settle();
      stop();
    }
    expect([words.read({ topic: 'A1' }).length, words.read({ topic: 'A60' }).length]).toEqual([0, 1]);
    expect(spaceOf({ item: 'A1', topic: 'A2' })).toEqual({ kind: 'item', id: 'A1' });
  });

  test('the half gives the shell its one door', () => {
    const { hooks } = (half as unknown as { shell: { hooks: Record<string, (context: unknown) => unknown> } }).shell;
    expect(Object.keys(hooks)).toEqual(['prose.words']);
    expect(hooks['prose.words']?.({ client: {}, daemon: 'd' })).toMatchObject({ read: expect.any(Function) });
  });
});
