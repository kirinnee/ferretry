import { describe, expect, test } from 'bun:test';
import { applyGlossary } from '../../../daemon/lib/stream/glossary.ts';

describe("the product's own words (voice accuracy)", () => {
  test.each([
    ['Furry Try', 'Ferretry'],
    ['ferret tri', 'Ferretry'],
    ['furry-tries', 'Ferretry'],
    ['clawed coat', 'Claude Code'],
    ['clod code', 'Claude Code'],
    ['cokero', 'Kokoro'],
    ['Cocrow', 'Kokoro'],
    ['cocro', 'Kokoro'],
    ['Cocoro', 'Kokoro'],
  ])('%s is not ordinary English, so it becomes %s anywhere', (heard, right) => {
    expect(applyGlossary(heard)).toBe(right);
    expect(applyGlossary(`so ${heard} again`)).toBe(`so ${right} again`);
  });

  test.each([
    ['fair tree', 'Ferretry'],
    ['fairy-try', 'Ferretry'],
    ['ferry tries', 'Ferretry'],
    ['demon', 'daemon'],
    ['demons', 'daemons'],
    ['Cloud Code', 'Claude Code'],
    ['clock caught', 'Claude Code'],
    ['cloud coat', 'Claude Code'],
    ['coke of', 'Kokoro'],
  ])('%s is ordinary English: it becomes %s only next to a product word', (heard, right) => {
    expect(applyGlossary(`the ${heard} again`)).toBe(`the ${heard} again`);
    expect(applyGlossary(`push the branch, the ${heard} again`)).toBe(`push the branch, the ${right} again`);
  });

  test('ordinary sentences are EXACTLY unchanged (the reviewer measured these rewritten)', () => {
    for (const sentence of [
      'The ferry tries to dock before dark.',
      'The fairy tree is my favorite part of the garden.',
      'The clock caught my eye.',
      'They offer a Coke of any size.',
    ])
      expect(applyGlossary(sentence)).toBe(sentence);
  });

  test('the owner’s real mishearings are still fixed in a developer sentence', () => {
    expect(applyGlossary('Is this the newest version? What a demon itself.')).toBe(
      'Is this the newest version? What a daemon itself.',
    );
    expect(applyGlossary('Restart the demon and check the preview.')).toBe('Restart the daemon and check the preview.');
    expect(applyGlossary('Open a PR for the Fair tree voice work.')).toBe('Open a PR for the Ferretry voice work.');
    expect(applyGlossary('Ask clock caught to run the tests in a new session.')).toBe(
      'Ask Claude Code to run the tests in a new session.',
    );
  });

  test('the alias itself is never the context ("cloud code" alone stays, "code" elsewhere makes it Claude Code)', () => {
    expect(applyGlossary('cloud code')).toBe('cloud code');
    expect(applyGlossary('cloud code wrote the code')).toBe('Claude Code wrote the code');
  });

  test('a plural stays a plural and a sentence keeps its capital', () => {
    expect(applyGlossary('Demons crashed. Demon restarted. The daemon is up.')).toBe(
      'Daemons crashed. Daemon restarted. The daemon is up.',
    );
  });

  test('other ordinary speech is never touched', () => {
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
    const once = applyGlossary('the demon told cloud code about fair tree, then furry try');
    expect(once).toBe('the daemon told Claude Code about Ferretry, then Ferretry');
    expect(applyGlossary(once)).toBe(once);
    const none = applyGlossary('furry try and a fair tree');
    expect(none).toBe('Ferretry and a Ferretry');
  });
});
