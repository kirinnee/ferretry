import { describe, expect, test } from 'bun:test';
import { applyGlossary } from '../../../daemon/lib/stream/glossary.ts';

describe("the product's own words (voice accuracy)", () => {
  test.each([
    ['ferret tri', 'Ferretry'],
    ['Furry-trie', 'Ferretry'],
    ['clod code', 'Claude Code'],
    ['clawed code', 'Claude Code'],
    ['cokero', 'Kokoro'],
    ['Cocrow', 'Kokoro'],
    ['cocro', 'Kokoro'],
    ['Cocoro', 'Kokoro'],
  ])('%s is not an everyday phrase, so it becomes %s anywhere', (heard, right) => {
    expect(applyGlossary(heard)).toBe(right);
    expect(applyGlossary(`so ${heard} again`)).toBe(`so ${right} again`);
  });

  test.each([
    ['furry tries', 'Ferretry'],
    ['Furry Try', 'Ferretry'],
    ['fair tree', 'Ferretry'],
    ['fairy-try', 'Ferretry'],
    ['ferry tries', 'Ferretry'],
    ['demon', 'daemon'],
    ['demons', 'daemons'],
    ['Cloud Code', 'Claude Code'],
    ['clock caught', 'Claude Code'],
    ['cloud coat', 'Claude Code'],
    ['clawed caught', 'Claude Code'],
    ['clod caught', 'Claude Code'],
    ['clod coat', 'Claude Code'],
    ['coke of', 'Kokoro'],
  ])('%s is everyday English: it becomes %s only next to a STRONG product word', (heard, right) => {
    expect(applyGlossary(`the ${heard} again`)).toBe(`the ${heard} again`);
    expect(applyGlossary(`push the commit, the ${heard} again`)).toBe(`push the commit, the ${right} again`);
  });

  test('everyday speech with a clod in it is left exactly as spoken', () => {
    const mower = 'A clod caught in the mower blade and stalled it.';
    expect(applyGlossary(mower)).toBe(mower);
  });

  test('generic words are not context: only the strong list is', () => {
    for (const generic of ['terminal', 'branch', 'voice', 'machine', 'code', 'session', 'test', 'file'])
      expect(applyGlossary(`the ${generic} and a demon`)).toBe(`the ${generic} and a demon`);
    for (const strong of [
      'ferret',
      'ferrets',
      'Ferretry',
      'Claude',
      'Codex',
      'daemon',
      'PR',
      'pull request',
      'commit',
      'rebase',
      'repo',
      'worktree',
      'preview',
      'TypeScript',
      'Kokoro',
      'Parakeet',
    ])
      expect(applyGlossary(`the ${strong} and a demon`)).toBe(`the ${strong} and a daemon`);
  });

  test('round one: the four sentences the reviewer measured stay EXACTLY unchanged', () => {
    for (const sentence of [
      'The ferry tries to dock before dark.',
      'The fairy tree is my favorite part of the garden.',
      'The clock caught my eye.',
      'They offer a Coke of any size.',
    ])
      expect(applyGlossary(sentence)).toBe(sentence);
  });

  test('round two: twenty everyday sentences stay EXACTLY unchanged', () => {
    for (const sentence of [
      'Can I get a Coke of any size at the terminal?',
      'The fairy tree has a low branch the kids can climb.',
      'The demon in that movie had a familiar voice.',
      'The furry tries to get a seat at the convention.',
      'The clock caught up with the machine after the power cut.',
      'My cloud code for the lockbox is on a sticky note in the file.',
      'The cloud coat I bought is warm in the session of rain.',
      'A coke of a different kind, please, in a test glass.',
      'The ferry tries again to leave the terminal in the fog.',
      'That fairy tree is where the voice came from in the story.',
      'The furry tries the branch, then the next one.',
      'Every demon in the game has its own voice.',
      'The old clock caught fire in the machine shop.',
      'Fair tree, fair try, fair enough.',
      'She has a coke of her own in the test kitchen.',
      'The demon ate the file and the code was gone, they said in the session.',
      'The ferry tries the terminal dock twice a day.',
      'He wore a cloud coat on the branch line.',
      'The demons in this book are friendly; the voice acting is great.',
      'The clock caught on a branch and the fairy tree fell.',
    ])
      expect(applyGlossary(sentence)).toBe(sentence);
  });

  test('the owner’s real mishearings are still fixed in a developer sentence', () => {
    expect(applyGlossary('Is this the newest version of the preview? What a demon itself.')).toBe(
      'Is this the newest version of the preview? What a daemon itself.',
    );
    expect(applyGlossary('Restart the demon and check the preview.')).toBe('Restart the daemon and check the preview.');
    expect(applyGlossary('Open a PR for the Fair tree voice work.')).toBe('Open a PR for the Ferretry voice work.');
    expect(applyGlossary('Ask clock caught to rebase the worktree.')).toBe('Ask Claude Code to rebase the worktree.');
    expect(applyGlossary('Is this the newest version? What a demon itself.')).toBe(
      'Is this the newest version? What a demon itself.',
    );
  });

  test('the alias itself is never the context ("cloud code" alone stays, a strong word elsewhere makes it Claude Code)', () => {
    expect(applyGlossary('cloud code')).toBe('cloud code');
    expect(applyGlossary('cloud code wrote the code')).toBe('cloud code wrote the code');
    expect(applyGlossary('cloud code wrote the commit')).toBe('Claude Code wrote the commit');
    expect(applyGlossary('ferret tries to run')).toBe('ferret tries to run');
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
      'Fair enough, I will try again, and the furry animal ran up a tree.',
      'The demonstration was fair; the coke was cold.',
      'Cloud storage and clock speed.',
      'A fair tri-county area.',
    ])
      expect(applyGlossary(sentence)).toBe(sentence);
  });

  test('it is whole-word and applying it twice is the same as once', () => {
    expect(applyGlossary('demonstrate the demonic')).toBe('demonstrate the demonic');
    const once = applyGlossary('the demon told cloud code about fair tree, then furry tri');
    expect(once).toBe('the daemon told Claude Code about Ferretry, then Ferretry');
    expect(applyGlossary(once)).toBe(once);
    const dev = applyGlossary('the demon told cloud code to commit the fair tree work, then furry tri');
    expect(dev).toBe('the daemon told Claude Code to commit the Ferretry work, then Ferretry');
    expect(applyGlossary(dev)).toBe(dev);
  });
});
