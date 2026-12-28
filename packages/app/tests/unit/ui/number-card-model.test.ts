import { describe, expect, test } from 'bun:test';
import { numberCardRows, numberCardSpoken } from '../../../src/ui/lib/number-card-model.ts';

describe('what the card on a number says', () => {
  test('what it is, in the words of each kind', () => {
    expect(numberCardRows({ kind: 'item' })).toEqual([{ label: 'What it is', text: 'An agenda item' }]);
    expect(numberCardRows({ kind: 'task' })?.[0]?.text).toBe('A task');
    expect(numberCardRows({ kind: 'topic' })?.[0]?.text).toBe('A topic');
  });

  test('where it stands only when the page has words for it, and whether it needs you in both answers', () => {
    expect(numberCardRows({ kind: 'task', stands: '  In progress ', needsYou: false })).toEqual([
      { label: 'What it is', text: 'A task' },
      { label: 'Where it stands', text: 'In progress' },
      { label: 'Needs you', text: 'No.' },
    ]);
    expect(numberCardRows({ kind: 'item', stands: '   ', needsYou: true })).toEqual([
      { label: 'What it is', text: 'An agenda item' },
      { label: 'Needs you', text: 'Yes, it waits for you.' },
    ]);
  });

  test('a private thing has no card: its number only', () => {
    expect(numberCardRows({ kind: 'task', stands: 'In progress', needsYou: true, isPrivate: true })).toBeNull();
    expect(numberCardRows({ kind: 'task', isPrivate: false })).not.toBeNull();
  });

  test('the same facts as one sentence for a screen reader', () => {
    const rows = numberCardRows({ kind: 'task', stands: 'In progress', needsYou: true }) ?? [];
    expect(numberCardSpoken(rows)).toBe('A task. Where it stands: In progress. Needs you: Yes, it waits for you.');
    expect(numberCardSpoken(numberCardRows({ kind: 'topic' }) ?? [])).toBe('A topic.');
  });
});
