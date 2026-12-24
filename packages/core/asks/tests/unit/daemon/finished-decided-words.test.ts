import { describe, expect, test } from 'bun:test';
import { decidedLine } from '../../../daemon/lib/finished.ts';

const same = (choice: string): string | undefined => (choice === 'o1' ? 'Home server' : undefined);

describe('what the owner decided, in the words a ferret reads on a finished item', () => {
  test('an approval, a refusal and a "good" say so, with what he added', () => {
    expect(decidedLine({ effect: 'approve' }, same)).toBe('You approved it.');
    expect(decidedLine({ effect: 'approve', text: 'go ahead' }, same)).toBe('You approved it. You added: go ahead');
    expect(decidedLine({ effect: 'reject', text: 'not now' }, same)).toBe('You refused it. You added: not now');
    expect(decidedLine({ effect: 'good' }, same)).toBe('You said it was good.');
    expect(decidedLine({ effect: 'good', text: 'best one yet' }, same)).toBe(
      'You said it was good. You added: best one yet',
    );
  });

  test('a choice names the label he saw, falls back to the stored word, and says nothing when no choice is kept', () => {
    expect(decidedLine({ effect: 'choose', choice: 'o1' }, same)).toBe('You chose Home server.');
    expect(decidedLine({ effect: 'choose', choice: 'o9' }, same)).toBe('You chose o9.');
    expect(decidedLine({ effect: 'choose' }, same)).toBeUndefined();
  });

  test('a reply is quoted when he typed one', () => {
    expect(decidedLine({ effect: 'clarify', text: 'which port?' }, same)).toBe('You replied: which port?');
    expect(decidedLine({ effect: 'clarify' }, same)).toBe('You replied.');
  });

  test('a filled-in form lists each field under the label he saw, many values joined', () => {
    const words = decidedLine(
      { effect: 'done', values: { region: 'East', days: ['Mon', 'Tue'] }, text: 'thanks' },
      same,
      id => (id === 'region' ? 'Region' : id),
    );
    expect(words).toBe('You filled it in:\n- Region: East\n- days: Mon, Tue You added: thanks');
  });

  test('a done with no values says he marked it done, with his words when he wrote any', () => {
    expect(decidedLine({ effect: 'done' }, same)).toBe('You marked it done.');
    expect(decidedLine({ effect: 'done', values: {} }, same)).toBe('You marked it done.');
    expect(decidedLine({ effect: 'done', text: 'all set' }, same)).toBe('You marked it done: all set');
  });

  test('an effect nobody knows says nothing rather than a guess', () => {
    expect(decidedLine({ effect: 'snooze' }, same)).toBeUndefined();
  });
});
