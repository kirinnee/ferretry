import { describe, expect, it } from 'bun:test';
import { saysHeavy, titleSaysHeavy } from '../../../contract/v2/index.ts';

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

describe('the title of a question', () => {
  it('says the act: a sum, spending, something deleted or something public', () => {
    for (const title of [
      'The till for 300 dollars',
      'EUR 40 for the bench',
      'A bench for $40',
      'Buy the till',
      'Delete the old customer list',
      'Publish the garden plan',
    ])
      expect(titleSaysHeavy(title), title).toBe(true);
  });

  it('may be about a price, which an answer still says', () => {
    for (const title of [
      'Pay of the driver',
      'Fruit delivery driver cost',
      'What does a driver cost?',
      'The 12 centres',
    ])
      expect(titleSaysHeavy(title), title).toBe(false);
    expect(saysHeavy(['Then it is paid.'])).toBe(true);
  });
});
