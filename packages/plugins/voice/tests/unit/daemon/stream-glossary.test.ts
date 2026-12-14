import { describe, expect, test } from 'bun:test';
import { applyGlossary } from '../../../daemon/lib/stream/glossary.ts';

describe("the product's own words (voice accuracy)", () => {
  test.each([
    ['Furry Try', 'Ferretry'],
    ['fair tree', 'Ferretry'],
    ['ferret tri', 'Ferretry'],
    ['fairy-try', 'Ferretry'],
    ['ferry tries', 'Ferretry'],
    ['demon', 'daemon'],
    ['Cloud Code', 'Claude Code'],
    ['clock caught', 'Claude Code'],
    ['clawed coat', 'Claude Code'],
    ['clod code', 'Claude Code'],
    ['cokero', 'Kokoro'],
    ['Cocrow', 'Kokoro'],
    ['cocro', 'Kokoro'],
    ['coke of', 'Kokoro'],
    ['Cocoro', 'Kokoro'],
  ])('%s becomes %s', (heard, right) => {
    expect(applyGlossary(heard)).toBe(right);
    expect(applyGlossary(`so ${heard} again`)).toBe(`so ${right} again`);
  });

  test('a plural stays a plural and a sentence keeps its capital', () => {
    expect(applyGlossary('demons')).toBe('daemons');
    expect(applyGlossary('Demons crashed. Demon restarted.')).toBe('Daemons crashed. Daemon restarted.');
  });

  test('ordinary speech is never touched', () => {
    for (const sentence of [
      'Take the ferry to the fair, it is a fair try.',
      'The fairy tale is cloudy; try the code on the clock.',
      'A cloud of code, a clock and a coat, caught in the tree.',
      'Fair enough, I will try again, and the furry ferret ran up a tree.',
      'The demonstration was fair; the coke was cold.',
      'Cloud storage and clock speed.',
    ])
      expect(applyGlossary(sentence)).toBe(sentence);
  });

  test('it is whole-word and applying it twice is the same as once', () => {
    expect(applyGlossary('demonstrate the demonic')).toBe('demonstrate the demonic');
    const once = applyGlossary('the demon told cloud code about fair tree');
    expect(once).toBe('the daemon told Claude Code about Ferretry');
    expect(applyGlossary(once)).toBe(once);
  });
});
