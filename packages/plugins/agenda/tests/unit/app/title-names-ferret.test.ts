import { describe, expect, it } from 'bun:test';
import { beginsWithName } from '../../../app/lib/title-names-ferret.ts';

describe('a title that already begins with the ferret’s name', () => {
  it('says the name once: the title has it, the line under it does not', () => {
    expect(beginsWithName('Tal needs a code', 'Tal')).toBe(true);
    expect(beginsWithName('  tal needs a code', 'Tal')).toBe(true);
    expect(beginsWithName('Tal', 'Tal')).toBe(true);
    expect(beginsWithName('Tal: a code', 'Tal')).toBe(true);
    // A card's own title starts with its reference: the name is looked for after it.
    expect(beginsWithName('^A3 · Tal needs a secret', 'Tal')).toBe(true);
  });

  it('still names the ferret when the title only starts with the same letters, or does not name it', () => {
    expect(beginsWithName('Talia needs a code', 'Tal')).toBe(false);
    expect(beginsWithName('A code for Tal', 'Tal')).toBe(false);
    expect(beginsWithName('Needs a code', 'Tal')).toBe(false);
    expect(beginsWithName('^A3 · Talia needs a secret', 'Tal')).toBe(false);
    expect(beginsWithName('^A3 · A code for Tal', 'Tal')).toBe(false);
    expect(beginsWithName('Tal needs a code', '')).toBe(false);
  });
});
