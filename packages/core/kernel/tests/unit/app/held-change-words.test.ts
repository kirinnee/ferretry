import { describe, expect, it } from 'bun:test';
import { allowWords, askedBy, questionOf, titleSaysIt } from '../../../app/config-files/held-change-words.ts';

describe('the yes of a held change says how many changes it lets through', () => {
  it('says this change for one and these N changes for several, as the title counts them', () => {
    expect(allowWords({ changes: ['a'] })).toBe('Allow this change');
    expect(allowWords({ changes: ['a', 'b'] })).toBe('Allow these 2 changes');
    expect(allowWords({ changes: ['a', 'b', 'c'] })).toBe('Allow these 3 changes');
  });
});

describe('the title of a held change is the question a person answers', () => {
  it('turns the common sentences into Kirin’s own terms, with no file name', () => {
    expect(questionOf({ changes: ['lets agents install tools without asking'] })).toBe(
      'Let ferrets install tools without asking?',
    );
    expect(questionOf({ changes: ['turns voice on'] })).toBe('Turn voice on?');
    expect(questionOf({ changes: ['raises the limit from 5 to 50'] })).toBe('Allow this change?');
  });
  it('counts several changes in one title, and says a removal as one', () => {
    expect(questionOf({ changes: ['a', 'b', 'c'] })).toBe('Allow 3 changes?');
    expect(questionOf({ changes: ['x'], removal: true })).toBe('Remove this settings file?');
  });
  it('lists the sentences only when the title does not already say the whole change', () => {
    expect(titleSaysIt({ changes: ['turns voice on'] })).toBe(true);
    expect(titleSaysIt({ changes: ['raises the limit from 5 to 50'] })).toBe(false);
    expect(titleSaysIt({ changes: ['a', 'b'] })).toBe(false);
    expect(titleSaysIt({ changes: ['turns voice on'], removal: true })).toBe(false);
  });
});

describe('the line under the title always says who made it, and is never folded', () => {
  const base = { path: 'voice.yaml' };
  it('says a person’s own change, a ferret’s, and both', () => {
    expect(askedBy({ ...base, ownSave: true })).toBe('You changed this just now');
    expect(askedBy({ ...base, ferretName: 'wren' })).toBe('Asked by wren');
    expect(askedBy({ ...base, ferretName: 'wren', alsoOwnSave: true })).toBe('Asked by wren, and changed by you too');
  });
  it('says plainly when nobody knows who made it, and when part of it came from outside', () => {
    expect(askedBy({ ...base })).toBe('Changed outside Ferretry, not known by whom');
    expect(askedBy({ ...base, ownSave: true, alsoOutside: true })).toBe(
      'You changed this just now, and it was changed outside Ferretry too',
    );
    // A ferret's change that somebody else also went over: every other hand is said, never only the ferret.
    expect(askedBy({ ...base, ferretName: 'wren', alsoOutside: true })).toBe(
      'Asked by wren, and changed outside Ferretry too',
    );
    expect(askedBy({ ...base, ferretName: 'wren', alsoOwnSave: true, alsoOutside: true })).toBe(
      'Asked by wren, and changed by you and outside Ferretry too',
    );
  });
  it('names the file of a removal, because its title cannot', () => {
    expect(askedBy({ ...base, removal: true, ownSave: true })).toBe('voice.yaml: You changed this just now');
  });
});
