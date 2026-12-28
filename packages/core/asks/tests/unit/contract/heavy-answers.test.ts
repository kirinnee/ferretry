import { describe, expect, it } from 'bun:test';
import { saysHeavy } from '../../../contract/v2/index.ts';

describe('what is written about an answer', () => {
  it('says that it costs money, deletes something or goes public', () => {
    for (const detail of [
      'It costs a little more each month.',
      'About $5 a day.',
      '5 € once.',
      'The old folder is deleted.',
      'Removes the copy; this cannot be undone.',
      'The page goes public.',
      'Everybody sees it at once.',
      'Published tonight.',
    ])
      expect(saysHeavy([undefined, detail]), detail).toBe(true);
  });

  it('says nothing of the kind', () => {
    for (const detail of ['The old lamps burn one night longer.', 'Nobody waits for it.', 'Step 5 comes first.', ''])
      expect(saysHeavy([detail]), detail).toBe(false);
    expect(saysHeavy([])).toBe(false);
    expect(saysHeavy([undefined])).toBe(false);
  });
});
