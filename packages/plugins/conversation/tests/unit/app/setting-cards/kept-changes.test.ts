/** The one record behind a setting card: small, names and values only, and never a reason for the page to fail. */
import { describe, expect, test } from 'bun:test';
import { memoryStore } from '@ferretry/app';
import { KEPT_CHANGES_KEY, type KeptChange, KeptChanges } from '../../../../app/setting-cards/kept-changes.ts';

const change = (card: string, more: Partial<KeptChange> = {}): KeptChange => ({
  card,
  name: 'voice.speed',
  old: '1.1',
  value: '1.0',
  at: 1,
  ...more,
});

describe('KeptChanges', () => {
  test('a press and its Undo survive a reload', () => {
    const storage = memoryStore();
    const first = new KeptChanges(storage);
    first.keep([change('a')]);
    expect(new KeptChanges(storage).snapshot()).toEqual([change('a')]);
    first.undone([{ card: 'a', name: 'voice.speed' }]);
    expect(new KeptChanges(storage).snapshot()).toEqual([change('a', { undone: true })]);
    first.keep([change('a', { at: 2 })]);
    expect(new KeptChanges(storage).snapshot()).toEqual([change('a', { at: 2 })]);
  });

  test('keeps the newest fifty', () => {
    const record = new KeptChanges(memoryStore());
    for (let index = 0; index < 60; index += 1) record.keep([change(`card-${String(index)}`)]);
    expect(record.snapshot()).toHaveLength(50);
    expect(record.snapshot()[0]?.card).toBe('card-10');
  });

  test('writes over what another tab stored since, and does not lose it', () => {
    const storage = memoryStore();
    const [here, there] = [new KeptChanges(storage), new KeptChanges(storage)];
    here.snapshot();
    there.keep([change('there')]);
    here.keep([change('here')]);
    expect(here.snapshot().map(each => each.card)).toEqual(['there', 'here']);
  });

  test.each([
    ['not JSON', '{'],
    ['another format', JSON.stringify({ format: 2, value: [change('a')] })],
    ['not a list', JSON.stringify({ format: 1, value: 'x' })],
  ])('reads %s as nothing kept', (_what, text) => {
    expect(new KeptChanges(memoryStore({ [KEPT_CHANGES_KEY]: text })).snapshot()).toEqual([]);
  });

  test('drops only the entry it cannot read, and takes a field it does not know', () => {
    const text = JSON.stringify({ format: 1, value: [{ card: 4 }, { ...change('a'), later: true }] });
    expect(new KeptChanges(memoryStore({ [KEPT_CHANGES_KEY]: text })).snapshot()).toEqual([change('a')]);
  });

  test('a full storage, which can still be read, loses no press of this page', () => {
    const storage = memoryStore();
    new KeptChanges(storage).keep([change('before')]);
    const full = {
      ...storage,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const record = new KeptChanges(full);
    record.keep([change('a')]);
    record.keep([change('b')]);
    record.undone([{ card: 'a', name: 'voice.speed' }]);
    expect(record.snapshot()).toEqual([change('before'), change('a', { undone: true }), change('b')]);
  });

  test('a browser that refuses storage keeps it for this page', () => {
    const refusing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => undefined,
    };
    for (const storage of [null, refusing]) {
      const record = new KeptChanges(storage);
      let told = 0;
      const stop = record.subscribe(() => {
        told += 1;
      });
      record.keep([change('a')]);
      record.keep([change('b')]);
      stop();
      expect(record.snapshot().map(each => each.card)).toEqual(['a', 'b']);
      expect(told).toBe(2);
    }
  });
});
