import { describe, expect, it } from 'bun:test';
import { readSoFar } from '../../app/features/list/read-so-far.ts';

describe('the sentence of a project whose list is not whole', () => {
  it('says how many are still to come and how many could not be read, each only when it is true', () => {
    expect(readSoFar(58, 2)).toBe('Read 58 of 60 repositories. 2 not read yet, the rest follows.');
    expect(readSoFar(58, 0, 2)).toBe('Read 58 of 60 repositories. 2 could not be read.');
    expect(readSoFar(50, 8, 2)).toBe(
      'Read 50 of 60 repositories. 8 not read yet, the rest follows. 2 could not be read.',
    );
  });
});
