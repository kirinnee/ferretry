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
    expect(ferretSaysOf('A plain background about what Nova says: nothing')).toBeUndefined();
    expect(ferretSaysOf('')).toBeUndefined();
  });
});
