import { describe, expect, it } from 'bun:test';
import { takeProjectWord } from '../../../../app/search/project-word.ts';

const HANDLES = new Map([
  ['ferretry', 'p-1'],
  ['old-name', 'p-1'],
  ['docs', 'p-2'],
]);

describe('+handle in the work search', () => {
  it('takes ONE known +handle out of the words, wherever it stands, and names the project by id', () => {
    expect(takeProjectWord('relay +ferretry handshake', HANDLES)).toEqual({
      words: 'relay handshake',
      project: 'p-1',
      handle: 'ferretry',
    });
    expect(takeProjectWord('+docs relay', HANDLES)).toMatchObject({ words: 'relay', project: 'p-2' });
  });

  it('reads the handle without regard to case, and an old handle as the project it was', () => {
    expect(takeProjectWord('relay +FerRetry', HANDLES)).toMatchObject({ project: 'p-1', handle: 'ferretry' });
    expect(takeProjectWord('relay +old-name', HANDLES)).toMatchObject({ project: 'p-1' });
  });

  it('leaves an unknown handle, a second one and an escaped one as ordinary words', () => {
    expect(takeProjectWord('relay +nothing', HANDLES)).toEqual({ words: 'relay +nothing' });
    expect(takeProjectWord('+ferretry +docs relay', HANDLES)).toEqual({
      words: '+docs relay',
      project: 'p-1',
      handle: 'ferretry',
    });
    expect(takeProjectWord('relay \\+ferretry', HANDLES)).toEqual({ words: 'relay \\+ferretry' });
  });

  it('leaves C++, a+b, +1 and a bare + alone, and does nothing before the handles are read', () => {
    for (const text of ['C++ relay', 'a+b relay', '+1 relay', '+ relay', 'relay+ferretry'])
      expect(takeProjectWord(text, HANDLES)).toEqual({ words: text });
    expect(takeProjectWord('relay +ferretry', undefined)).toEqual({ words: 'relay +ferretry' });
    expect(takeProjectWord('relay +ferretry', new Map())).toEqual({ words: 'relay +ferretry' });
  });

  it('says +handle alone as no words left', () => {
    expect(takeProjectWord('  +ferretry ', HANDLES)).toEqual({ words: '', project: 'p-1', handle: 'ferretry' });
  });
});
