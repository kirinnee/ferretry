import { describe, expect, test } from 'bun:test';
import { InstantSchema } from '@ferretry/std';
import type { PackRow } from '../../../contract/index.ts';
import { helperState, helperWord } from '../../../app/lib/helper-state.ts';

const row = (id: string, overrides: Partial<PackRow> = {}): PackRow => ({
  id,
  name: id,
  parent: 'lead',
  depth: 1,
  model: 'claude-opus-5-5',
  state: 'running',
  ferretState: 'working',
  ...overrides,
});

const last = (text: string): PackRow['last'] => ({
  at: InstantSchema.parse('2026-10-20T00:00:00.000Z'),
  source: 'note',
  text,
});

describe('helperState', () => {
  test('reads every row state as one of the lead reader’s words, with the reason when there is one', () => {
    const cases: Array<[PackRow, string, string | undefined]> = [
      [row('c', { ferretState: 'starting' }), 'Starting', undefined],
      [row('c'), 'Working', undefined],
      [row('c', { state: 'waiting', ferretState: 'idle' }), 'Waiting', undefined],
      [row('c', { state: 'needs-you', last: last('  Which branch?  ') }), 'Needs you', 'Which branch?'],
      [row('c', { state: 'needs-you' }), 'Needs you', undefined],
      [row('c', { state: 'ended', ferretState: 'stopped', last: last('out of quota') }), 'Ended', 'out of quota'],
      [row('c', { state: 'ended', ferretState: 'stopped' }), 'Ended', undefined],
    ];
    for (const [input, word, reason] of cases) {
      const reading = helperState(input);
      expect([reading.word, reading.reason]).toEqual([word, reason]);
    }
  });

  test('a card says the same word as every helper surface', () => {
    expect(helperWord(row('c'))).toBe('Working');
    expect(helperWord(row('c', { ferretState: 'starting' }))).toBe('Starting');
    expect(helperWord(row('c', { state: 'waiting' }))).toBe('Waiting');
    expect(helperWord(row('c', { state: 'needs-you' }))).toBe('Needs you');
    expect(helperWord(row('c', { state: 'ended', ferretState: 'stopped' }))).toBe('Ended');
  });
});
