/** Which files of a list stand below the rest: only a file every sentence of which is, whole, a known harmless form. */
import { describe, expect, it } from 'bun:test';
import { asSentence, fileIsKnownHarmless, HARMLESS_FORMS } from '../../../app/config-files/held-set-weight.ts';

const FORMS = [/^a new label "[^"]*" may be listed$/u];

describe('known harmless, by the whole form', () => {
  it('the list of forms is empty today: nothing is below the top', () => {
    expect(HARMLESS_FORMS).toEqual([]);
    expect(fileIsKnownHarmless(['a new label "x" may be listed'], false)).toBe(false);
  });

  it('a sentence nobody knows is on top', () => {
    expect(fileIsKnownHarmless(['the proxy goes out directly'], false, FORMS)).toBe(false);
  });

  it('a harmless form with a word about money inside the name is still known by its whole form', () => {
    expect(fileIsKnownHarmless(['a new label "spend cap" may be listed'], false, FORMS)).toBe(true);
  });

  it('a word of the form inside another sentence is not the form', () => {
    expect(fileIsKnownHarmless(['a new label "x" may be listed and the budget is raised to 900'], false, FORMS)).toBe(
      false,
    );
  });

  it('a file with one harmless and one unknown sentence is on top', () => {
    expect(fileIsKnownHarmless(['a new label "x" may be listed', 'the budget is raised'], false, FORMS)).toBe(false);
  });

  it('a removal is on top, and so is a file with no sentence', () => {
    expect(fileIsKnownHarmless(['a new label "x" may be listed'], true, FORMS)).toBe(false);
    expect(fileIsKnownHarmless([], false, FORMS)).toBe(false);
  });

  it('a sentence starts a row with a capital and keeps the daemon\u2019s words', () => {
    expect(asSentence('a runtime may spend up to 40 a day')).toBe('A runtime may spend up to 40 a day');
    expect(asSentence('')).toBe('');
  });
});
