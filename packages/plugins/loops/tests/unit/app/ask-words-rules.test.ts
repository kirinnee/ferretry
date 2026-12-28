import { describe, expect, test } from 'bun:test';
import { wakeLines } from '../../../app/lib/ask-words.ts';

const base = { decisionApi: false, modelFilter: false };

describe('what wakes a watch, in the words the owner reads before he approves it', () => {
  test('every kind of rule reads as a sentence, in order, with the hidden characters of a phrase made visible', () => {
    const lines = wakeLines({
      ...base,
      rules: [
        { kind: 'exit-nonzero' },
        { kind: 'threshold', op: 'above', limit: 90 },
        { kind: 'contains', text: 'ERROR', ignoreCase: false },
        { kind: 'contains', text: 'warn', ignoreCase: true },
        { kind: 'not-contains', text: 'ready', ignoreCase: false },
        { kind: 'not-contains', text: 'ok', ignoreCase: true },
        { kind: 'changed' },
      ],
    } as never);
    expect(lines).toEqual([
      'the command exits with an error',
      'the number is above 90',
      'the answer holds “ERROR”',
      'the answer holds “warn” (any case)',
      'the answer no longer holds “ready”',
      'the answer no longer holds “ok” (any case)',
      'the answer changes',
    ]);
  });

  test('a phrase with an invisible character is shown with it spelled out, never raw', () => {
    const [line] = wakeLines({ ...base, rules: [{ kind: 'contains', text: 'a\u202eb', ignoreCase: false }] } as never);
    expect(line).not.toContain('\u202e');
    expect(line).toContain('\\u202e');
  });

  test('the decision API and the cheap model are named after the rules, when they are on', () => {
    expect(wakeLines({ rules: [], decisionApi: true, modelFilter: true } as never)).toEqual([
      'the decision API says so, when the rules leave a doubt',
      'the cheap model says so, when the rules and the API leave a doubt',
    ]);
  });
});
