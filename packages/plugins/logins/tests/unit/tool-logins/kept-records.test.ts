/** Whose record still names a login: a ferret that runs, that ended or that is archived; and never a no when nobody can say. */
import { describe, expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { keptRecordNames, runningOn } from '../../../daemon/lib/tool-logins/kept-records.ts';

type Asked = Parameters<typeof keptRecordNames>[0];
const on = (id: string, login?: string, state = 'stopped') => ({
  id,
  state,
  ...(login === undefined ? {} : { login }),
});

function ferrets(
  options: {
    readonly live?: readonly object[];
    /** What the archive answers, one answer for each time it is asked; the last one stays. */
    readonly archive?: readonly (readonly string[] | undefined)[];
    readonly documents?: Record<string, object | Error>;
  } = {},
) {
  const read: string[] = [];
  const archive = [...(options.archive ?? [[]])];
  const api = {
    list: async () => options.live ?? [],
    archivedFerrets: () => (archive.length > 1 ? archive.shift() : archive[0]),
    get: async (id: string) => {
      read.push(id);
      const found = options.documents?.[id];
      if (found instanceof Error) throw found;
      return found;
    },
  } as unknown as Pick<FerretsApi, 'list' | 'get' | 'archivedFerrets'>;
  return { api: api as NonNullable<Asked>, read };
}

describe('whether a ferret that is kept here was on a login', () => {
  test('one that runs and one that ended: yes, and no archive is read for it', async () => {
    for (const state of ['working', 'stopped']) {
      const f = ferrets({ live: [on('a'), on('b', 'kiro-work', state)], archive: [['c']] });
      expect(await keptRecordNames(f.api, 'kiro-work')).toBe(true);
      expect(f.read).toEqual([]);
    }
  });
  test('an archived one: yes; and no when none of them names it, whatever their records are', async () => {
    const documents = { c: on('c', 'kiro-home'), d: on('d', 'kiro-work'), gone: undefined as never };
    expect(await keptRecordNames(ferrets({ archive: [['c', 'gone', 'd']], documents }).api, 'kiro-work')).toBe(true);
    expect(await keptRecordNames(ferrets({ archive: [['c', 'gone']], documents }).api, 'kiro-work')).toBe(false);
    expect(await keptRecordNames(ferrets().api, 'kiro-work')).toBe(false);
  });
  test('one that goes into the archive, or comes back out of it, while the others are read is not missed', async () => {
    const documents = { a: on('a', 'kiro-work') };
    for (const archive of [
      [[], ['a']],
      [['a'], []],
    ])
      expect(await keptRecordNames(ferrets({ archive, documents }).api, 'kiro-work')).toBe(true);
  });
  test('nobody can say: no Ferrets, an archive that is not read yet, a list or a record that breaks', async () => {
    expect(await keptRecordNames(undefined, 'kiro-work')).toBeUndefined();
    expect(await keptRecordNames(ferrets({ archive: [undefined] }).api, 'kiro-work')).toBeUndefined();
    // Just after a start: the list is short as well, though the archive is read a moment later.
    expect(await keptRecordNames(ferrets({ archive: [undefined, []] }).api, 'kiro-work')).toBeUndefined();
    const broken = ferrets({ archive: [['a']], documents: { a: new Error('the disk') } });
    expect(await keptRecordNames(broken.api, 'kiro-work')).toBeUndefined();
    const { api } = ferrets();
    const noList = { ...api, list: async () => Promise.reject(new Error('no')) } as NonNullable<Asked>;
    expect(await keptRecordNames(noList, 'kiro-work')).toBeUndefined();
  });
  test('a Ferrets that keeps no archive has none', async () => {
    const { archivedFerrets: _none, ...api } = ferrets({ live: [on('a', 'kiro-home')] }).api;
    expect(await keptRecordNames(api as NonNullable<Asked>, 'kiro-work')).toBe(false);
  });
});

describe('whether a ferret that runs is on a login', () => {
  test('one that runs: yes; one that ended, or that is on another: no', async () => {
    const live = [on('a', 'kiro-work', 'working'), on('b', 'kiro-home'), on('c')];
    expect(await runningOn(ferrets({ live }).api, 'kiro-work')).toBe(true);
    expect(await runningOn(ferrets({ live }).api, 'kiro-home')).toBe(false);
  });
  test('nobody can say: no Ferrets, a computer that just started and has not read its records, a list that breaks', async () => {
    expect(await runningOn(undefined, 'kiro-work')).toBeUndefined();
    expect(await runningOn(ferrets({ archive: [undefined] }).api, 'kiro-work')).toBeUndefined();
    const { api } = ferrets();
    const noList = { ...api, list: async () => Promise.reject(new Error('no')) } as NonNullable<Asked>;
    expect(await runningOn(noList, 'kiro-work')).toBeUndefined();
  });
});
