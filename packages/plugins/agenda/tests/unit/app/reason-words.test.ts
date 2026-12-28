/**
 * "BECAUSE" stands only before the reason of a ferret's own item; what a program wrote stays as written, and a reason that begins with it already is not said twice.
 */
import { describe, expect, it } from 'bun:test';
import { reasonWords } from '../../../app/features/agenda/ask-need.tsx';

describe('the words of the reason of a pick', () => {
  it('says Because before a ferret’s own reason', () => {
    expect(reasonWords('It starts the work at once.', true)).toBe('Because it starts the work at once.');
  });
  it('does not say it twice', () => {
    expect(reasonWords('Because it is free.', true)).toBe('Because it is free.');
  });
  it('leaves a program’s sentence as it is written', () => {
    expect(reasonWords('Approve only if what will be done is what you want.', false)).toBe(
      'Approve only if what will be done is what you want.',
    );
  });
});
