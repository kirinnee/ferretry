import { describe, expect, it } from 'bun:test';
import { filesLine, filesOfAnswer } from '../../../../app/lib/answer-files.ts';

describe('the files that went with an answer', () => {
  it('names them from what the machine stored, and says nothing for any other shape', () => {
    expect(filesLine({ effect: 'choose', fileNames: ['a.png', 'b.pdf'] })).toBe(
      '2 files with this answer: a.png, b.pdf',
    );
    expect(filesLine({ fileNames: ['only.png'] })).toBe('1 file with this answer: only.png');
    for (const other of [
      undefined,
      null,
      'text',
      4,
      {},
      { fileNames: 'a.png' },
      { fileNames: [] },
      { fileNames: [4, ''] },
    ])
      expect(filesLine(other)).toBeUndefined();
    expect(filesOfAnswer({ fileNames: ['a.png', 4, ' ', 'b.png'] })).toEqual(['a.png', 'b.png']);
  });
});
