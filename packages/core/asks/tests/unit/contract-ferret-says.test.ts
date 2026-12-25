import { describe, expect, it } from 'bun:test';
import { ferretSaysOf } from '../../contract/v2/index.ts';

describe('ferretSaysOf', () => {
  it('reads the ferret\u2019s words of a result card, named after the ferret, and nothing from another text', () => {
    expect(ferretSaysOf('Nova says: The old rows are deleted.')).toEqual({
      name: 'Nova',
      words: 'The old rows are deleted.',
    });
    expect(ferretSaysOf('Nova says:\n\n- One.\n- Two.')).toEqual({ name: 'Nova', words: '- One.\n- Two.' });
    expect(ferretSaysOf('Nova says:')).toBeUndefined();
    // A name may be long and have spaces (the schema's 64 letters), but a text with another mark before "says:" is no ferret's.
    expect(ferretSaysOf('Fix the garden gate colour says: The gate is red.')).toEqual({
      name: 'Fix the garden gate colour',
      words: 'The gate is red.',
    });
    expect(ferretSaysOf('A plain background, about what Nova says: nothing')).toBeUndefined();
    expect(ferretSaysOf(`${'x'.repeat(65)} says: too long a name`)).toBeUndefined();
    expect(ferretSaysOf('')).toBeUndefined();
  });
});
