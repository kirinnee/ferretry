import { describe, expect, test } from 'bun:test';
import {
  changedKeyPaths,
  HELD_SAVE_WORDS,
  heldSaveInTerminal,
  waitingChangeWords,
} from '../../../contract/config-waiting.ts';

describe('the words of a save that is waiting for the owner (docs/config-files.md rule 3)', () => {
  test('the sentences, that the person’s own change waits with them, and the two real ways out', () => {
    expect(waitingChangeWords(['agents may now control Ferretry settings', 'turns simple mode off'])).toBe(
      'A change is waiting: agents may now control Ferretry settings; turns simple mode off. Your change waits with it. Confirm it in Settings › Files (or with `config confirm`), or take it out of the file and save again.',
    );
    expect(waitingChangeWords(['a'], ['agentControl.ferretrySettings'])).toContain(
      'take it out of the file (agentControl.ferretrySettings) and save again',
    );
    expect(waitingChangeWords(['a'], ['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8'])).toContain(
      '(k1, k2, k3, k4, k5, k6 and 2 more)',
    );
  });

  test('with no sentence to show, the generic words say the same thing, and never "saved" or "discard"', () => {
    expect(waitingChangeWords([])).toBe(HELD_SAVE_WORDS);
    expect(HELD_SAVE_WORDS).toContain('your change waits with it');
    expect(HELD_SAVE_WORDS).not.toMatch(/saved|applied|discard/iu);
  });

  test('a terminal is told what did not happen and both ways out, by file, command and key path, never a value', () => {
    expect(
      heldSaveInTerminal({
        file: 'limits.yaml',
        binary: 'fy',
        sentences: ['agents may now control Ferretry settings'],
        keys: ['agentControl.ferretrySettings'],
      }),
    ).toBe(
      'Wrote limits.yaml, but it is not in effect yet: a change in it waits for your confirmation: agents may now control Ferretry settings. What you saved waits with it.\n  confirm it: fy config confirm limits.yaml\n  or take it out of limits.yaml (agentControl.ferretrySettings) and save again',
    );
    expect(heldSaveInTerminal({ file: 'limits.yaml', binary: 'fy', sentences: [] })).not.toContain(
      'waits for your confirmation:',
    );
    expect(heldSaveInTerminal({ file: 'limits.yaml', binary: 'fy' })).toContain('fy config confirm limits.yaml');
  });
});

describe('changedKeyPaths: which keys differ, never a value', () => {
  test('names the nested key, a key only one side has, and a list as one whole key', () => {
    expect(
      changedKeyPaths(
        { enabled: true, fleet: { tasksMax: 1000 }, hooks: [1, 2] },
        { enabled: true, fleet: { tasksMax: 5000 }, agentControl: { ferretrySettings: true }, hooks: [1, 3] },
      ),
    ).toEqual(['fleet.tasksMax', 'hooks', 'agentControl.ferretrySettings']);
    expect(changedKeyPaths({ a: 1, b: 2 }, { a: 1 })).toEqual(['b']);
  });

  test('is empty for the same value and never contains a value', () => {
    expect(changedKeyPaths({ a: { b: [1] } }, { a: { b: [1] } })).toEqual([]);
    expect(changedKeyPaths({ token: 'sk-old' }, { token: 'sk-new' }).join(' ')).not.toContain('sk-');
  });

  test('a nothing is an empty mapping; any other side that is not a mapping is one whole value', () => {
    expect(changedKeyPaths(undefined, { a: 1 })).toEqual(['a']);
    expect(changedKeyPaths(undefined, 3)).toEqual(['(the whole file)']);
    expect(changedKeyPaths(null, null)).toEqual([]);
    expect(changedKeyPaths({ a: 1 }, [1])).toEqual(['(the whole file)']);
  });
});
