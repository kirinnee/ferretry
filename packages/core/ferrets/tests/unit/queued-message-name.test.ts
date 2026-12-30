import { describe, expect, test } from 'bun:test';
import { queuedMessageName, sendIdOfQueuedName } from '../../contract/index.ts';

const NAME = /^[a-z0-9_-]{1,128}$/u;

describe('the name of a queued-message file', () => {
  test('a plain send id is its own name, letter for letter: files of before are still found', () => {
    for (const id of [
      'send-1',
      '0b5e81b2-4c4d-4e10-9f00-0123456789ab',
      'work_1-again-2',
      'a__b',
      '_',
      'x'.repeat(128),
    ]) {
      expect(queuedMessageName(id)).toBe(id);
      expect(sendIdOfQueuedName(id)).toBe(id);
    }
  });

  test('every other id has a safe name that reads back as that id', () => {
    for (const id of [
      'deliver:an_a8e93694',
      'deliver:an_a8e93694~2',
      'more:agd_1/0b5e-81',
      'kernel.ferret-ask:7:end',
      'Send-A',
      '../../escape',
      'a:_b',
      'a__3a__b',
      ':_3a__',
      'grün 🌱',
    ]) {
      const name = queuedMessageName(id);
      expect(name).toMatch(NAME);
      expect(sendIdOfQueuedName(name as string)).toBe(id);
    }
  });

  test('no two ids share a name: every id of up to five of the letters an escape is made of', () => {
    const names = new Map<string, string>();
    let ids = [''];
    for (let length = 1; length <= 5; length += 1) {
      ids = ids.flatMap(id => ['_', '3', 'a', ':', 'A', '-'].map(letter => id + letter));
      for (const id of ids) {
        const name = queuedMessageName(id) as string;
        expect(names.get(name) ?? id).toBe(id);
        names.set(name, id);
      }
    }
    expect(names.size).toBe(6 + 6 ** 2 + 6 ** 3 + 6 ** 4 + 6 ** 5);
  });

  test('no id, or one too long, has none; a number that is no letter stays as it stands', () => {
    expect(queuedMessageName('')).toBeUndefined();
    expect(queuedMessageName('x'.repeat(129))).toBeUndefined();
    expect(queuedMessageName(':'.repeat(40))).toBeUndefined();
    expect(sendIdOfQueuedName('a__ffffff__b')).toBe('a__ffffff__b');
  });
});
