import { describe, expect, test } from 'bun:test';
import { HELD_SAVE_WORDS, heldSaveInTerminal, waitingChangeWords } from '../../../contract/config-waiting.ts';

describe('the words of a save that is waiting for the owner (docs/config-files.md rule 3)', () => {
  test('the sentences, what to do, and that the person’s own change waits with them', () => {
    expect(waitingChangeWords(['agents may now control Ferretry settings', 'turns simple mode off'])).toBe(
      'A change is waiting: agents may now control Ferretry settings; turns simple mode off. Confirm or discard it first. Your change waits with it.',
    );
  });

  test('with no sentence to show, the generic words say the same thing', () => {
    expect(waitingChangeWords([])).toBe(HELD_SAVE_WORDS);
    expect(HELD_SAVE_WORDS).toContain('your change waits with it');
    expect(HELD_SAVE_WORDS).not.toMatch(/saved|applied/iu);
  });

  test('a terminal is told what did not happen and both ways out, by file and command, never a value', () => {
    expect(
      heldSaveInTerminal({
        file: 'limits.yaml',
        binary: 'fy',
        sentences: ['agents may now control Ferretry settings'],
      }),
    ).toBe(
      'Wrote limits.yaml, but it is not in effect yet: a change in it waits for your confirmation: agents may now control Ferretry settings. What you saved waits with it.\n  confirm: fy config confirm limits.yaml\n  or take the waiting lines out of limits.yaml and save again',
    );
    expect(heldSaveInTerminal({ file: 'limits.yaml', binary: 'fy', sentences: [] })).not.toContain(
      'waits for your confirmation:',
    );
    expect(heldSaveInTerminal({ file: 'limits.yaml', binary: 'fy' })).toContain('fy config confirm limits.yaml');
  });
});
