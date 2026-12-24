/**
 * A SPEC CUT INTO SECTIONS and compared with an older text (`app/lib/spec-sections.ts`), and the record of which text this device last read
 * (`app/lib/item-work-read.ts`): the pieces behind "changed since you last read it here, section by section" in an item's spec tab.
 */

import { describe, expect, it } from 'bun:test';
import { KEPT, noteRead, type ReadKeeper } from '../../../app/lib/item-work-read.ts';
import { diffSections, splitSections } from '../../../app/lib/spec-sections.ts';

const V1 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA round lid.\n\n## Handle\n\nWood.\n';
const V2 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA square lid.\n\n## Spout\n\nLong.\n';

describe('splitSections', () => {
  it('cuts at headings, keeps the opening text, and ignores a heading inside a fenced block', () => {
    const sections = splitSections('Intro words\n\n# One\n\n```\n# not a heading\n```\n\n## Two\n\nbody');
    expect(sections.map(section => section.heading)).toEqual(['', 'One', 'Two']);
    expect(sections[1]?.text).toContain('# not a heading');
  });
  it('keeps a fence inside a longer fence whole, and a ~~~ line inside a backtick block does not flip the state', () => {
    const nested = splitSections('# A\n\n````md\n```\n# x\n```\n````\n\n# B\n\nafter');
    expect(nested.map(section => section.heading)).toEqual(['A', 'B']);
    const mixed = splitSections('# A\n\n```\n~~~\n# y\n```\n\n# B\n\nafter');
    expect(mixed.map(section => section.heading)).toEqual(['A', 'B']);
  });
  it('finds headings in a text with Windows line ends', () => {
    const sections = splitSections('# A\r\n\r\ntext\r\n\r\n## B\r\n\r\nmore\r\n');
    expect(sections.map(section => section.heading)).toEqual(['A', 'B']);
  });
  it('has no section for an empty text', () => {
    expect(splitSections('')).toEqual([]);
    expect(splitSections('  \n\n')).toEqual([]);
  });
});

describe('diffSections', () => {
  it('marks a section whose body differs as changed, a new heading as new, and a lost one as removed', () => {
    const diff = diffSections(V1, V2);
    expect(diff.sections.map(section => [section.heading, section.change])).toEqual([
      ['Kettle', 'same'],
      ['Lid', 'changed'],
      ['Spout', 'new'],
    ]);
    expect(diff.removed).toEqual(['Handle']);
  });
  it('matches a heading ignoring case and spacing, and does not call a moved section changed', () => {
    const diff = diffSections('## a  b\n\nx\n\n## c\n\ny', '## C\n\ny\n\n## A B\n\nx');
    expect(diff.sections.every(section => section.change === 'same')).toBe(true);
  });
  it('marks nothing when there is no older text', () => {
    const diff = diffSections(null, V2);
    expect(diff.sections.every(section => section.change === 'same')).toBe(true);
    expect(diff.removed).toEqual([]);
  });
  it('is the same text under Windows line ends', () => {
    expect(diffSections(V1, V1.replace(/\n/g, '\r\n')).sections.every(section => section.change === 'same')).toBe(true);
  });
  it('keeps two sections of the same name apart: a change is seen, a removal is seen, and nothing else is a false alarm', () => {
    const was = '## A\n\n### Files\n\nx\n\n## B\n\n### Files\n\ny\n';
    // A: a change under one parent is not hidden by the other.
    const edited = diffSections(was, '## A\n\n### Files\n\ny\n\n## B\n\n### Files\n\ny\n');
    expect(edited.sections.map(section => section.change)).toEqual(['same', 'changed', 'same', 'same']);
    // B: removing the first one is seen.
    expect(diffSections(was, '## A\n\n## B\n\n### Files\n\ny\n').removed).toEqual(['Files']);
    // C: nothing changed, nothing is marked.
    expect(diffSections(was, was).sections.every(section => section.change === 'same')).toBe(true);
  });
  it('keeps the same name twice under one parent apart by its count', () => {
    const was = '## A\n\n### Files\n\nx\n\n### Files\n\ny\n';
    const diff = diffSections(was, '## A\n\n### Files\n\nx\n\n### Files\n\nz\n');
    expect(diff.sections.map(section => section.change)).toEqual(['same', 'same', 'changed']);
  });
});

const keeper = (): ReadKeeper & { readonly map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: key => void map.delete(key),
  };
};

describe('the title', () => {
  it('is left out of every place when there is exactly one, so a new title does not make every section new, but it is still a change', () => {
    const diff = diffSections(
      '# Keep the old button\n\nBoils.\n\n## Lid\n\nRound.\n',
      '# Remove the old button\n\nBoils.\n\n## Lid\n\nRound.\n',
    );
    // The title's section holds the words under it, so there are two sections: the title (changed) and Lid.
    expect(diff.sections.map(section => section.change)).toEqual(['changed', 'same']);
    expect(diff.removed).toEqual([]);
  });
  it('decides "exactly one title" for both texts together: a second title on one side only changes nothing else', () => {
    const was = '# Kettle\n\nBoils.\n\n## Lid\n\nRound.\n';
    const diff = diffSections(was, `${was}\n# Notes\n\nWords.\n`);
    expect(diff.sections.map(section => [section.heading, section.change])).toEqual([
      ['Kettle', 'same'],
      ['Lid', 'same'],
      ['Notes', 'new'],
    ]);
    expect(diff.removed).toEqual([]);
  });
  it('keeps two titles in the path, so the sections under them stay apart', () => {
    const was = '# A\n\n## Files\n\nx\n\n# B\n\n## Files\n\ny\n';
    expect(
      diffSections(was, '# A\n\n## Files\n\ny\n\n# B\n\n## Files\n\ny\n').sections.map(section => section.change),
    ).toEqual(['same', 'changed', 'same', 'same']);
  });
});

describe('headings', () => {
  it('keeps a # that is part of the words, and drops closing hashes after a space, as the daemon does', () => {
    expect(splitSections('## Use C#\n\nx\n\n## Goal ##\n\ny').map(section => section.heading)).toEqual([
      'Use C#',
      'Goal',
    ]);
    expect(diffSections('## Use C\n\nx', '## Use C#\n\nx').sections.map(section => section.change)).toEqual(['new']);
  });
});

describe('comments', () => {
  it('do not cut a section: a heading inside one is no heading', () => {
    const sections = splitSections('## A\n\n<!--\n## Hidden\n-->\n\n## B\n\nx');
    expect(sections.map(section => section.heading)).toEqual(['A', 'B']);
    expect(splitSections('## A\n\n<!--\n## Hidden\n\n## B\n').map(section => section.heading)).toEqual(['A']);
  });
});

describe('noteRead', () => {
  it('compares with the last older version read, and keeps that comparison when the same version is read again', () => {
    const store = keeper();
    expect(noteRead(store, 'd1', 'F1', { version: 1, markdown: V1 })).toEqual({ kind: 'first' });
    expect(noteRead(store, 'd1', 'F1', { version: 2, markdown: V2 })).toEqual({
      kind: 'newer',
      before: { version: 1, markdown: V1 },
    });
    expect(noteRead(store, 'd1', 'F1', { version: 2, markdown: V2 })).toEqual({
      kind: 'again',
      before: { version: 1, markdown: V1 },
    });
  });
  it('keeps each task and each machine apart, never overwrites a newer read with an older one, and survives a broken record or no storage', () => {
    const store = keeper();
    noteRead(store, 'd1', 'F1', { version: 3, markdown: 'c' });
    expect(noteRead(store, 'd1', 'F1', { version: 2, markdown: 'b' })).toEqual({ kind: 'none' });
    expect(noteRead(store, 'd1', 'F2', { version: 1, markdown: 'x' })).toEqual({ kind: 'first' });
    // The same task id on another machine is another task.
    expect(noteRead(store, 'd2', 'F1', { version: 4, markdown: 'd' })).toEqual({ kind: 'first' });
    store.map.set('fy:board:item-work-spec:d1:F1', '{not json');
    expect(noteRead(store, 'd1', 'F1', { version: 4, markdown: 'd' })).toEqual({ kind: 'first' });
    expect(noteRead(null, 'd1', 'F1', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
  });
  it('keeps no record without a machine', () => {
    const store = keeper();
    expect(noteRead(store, undefined, 'F1', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
    expect(store.map.size).toBe(0);
  });
  it('keeps only the last tasks it was asked about', () => {
    const store = keeper();
    for (let task = 0; task < KEPT + 5; task += 1) noteRead(store, 'd1', `F${task}`, { version: 1, markdown: 'a' });
    const copies = [...store.map.keys()].filter(key => key.includes('item-work-spec'));
    expect(copies).toHaveLength(KEPT);
    expect(store.map.has('fy:board:item-work-spec:d1:F0')).toBe(false);
    expect(store.map.has(`fy:board:item-work-spec:d1:F${KEPT + 4}`)).toBe(true);
  });
  it('counts opening the same version again for the tasks kept', () => {
    const store = keeper();
    noteRead(store, 'd1', 'F0', { version: 1, markdown: 'a' });
    for (let task = 1; task < KEPT; task += 1) noteRead(store, 'd1', `F${task}`, { version: 1, markdown: 'a' });
    // F0 is the oldest; opening it again makes it the newest, so the next new task drops F1 and keeps F0.
    noteRead(store, 'd1', 'F0', { version: 1, markdown: 'a' });
    noteRead(store, 'd1', 'FNEW', { version: 1, markdown: 'a' });
    expect(store.map.has('fy:board:item-work-spec:d1:F0')).toBe(true);
    expect(store.map.has('fy:board:item-work-spec:d1:F1')).toBe(false);
  });
  it('says "first" only when it is known: after a copy was let go, a task with no copy says nothing', () => {
    const store = keeper();
    for (let task = 0; task < KEPT + 1; task += 1) noteRead(store, 'd1', `F${task}`, { version: 1, markdown: 'a' });
    expect(noteRead(store, 'd1', 'F0', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
    expect(noteRead(store, 'd1', 'FNEWER', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
  });
  it('still compares with an older copy that is there when the store refuses the new write', () => {
    const store = keeper();
    noteRead(store, 'd1', 'F1', { version: 1, markdown: 'a' });
    const refusing: ReadKeeper = {
      getItem: key => store.getItem(key),
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => undefined,
    };
    expect(noteRead(refusing, 'd1', 'F1', { version: 2, markdown: 'b' })).toEqual({
      kind: 'newer',
      before: { version: 1, markdown: 'a' },
    });
  });
  it('says nothing about a list it cannot read', () => {
    const store = keeper();
    store.map.set('fy:board:item-work-index', '{not json');
    expect(noteRead(store, 'd1', 'F1', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
  });
  it('costs only the comparison when the store refuses a write', () => {
    const refusing: ReadKeeper = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => undefined,
    };
    expect(noteRead(refusing, 'd1', 'F1', { version: 1, markdown: 'a' })).toEqual({ kind: 'none' });
  });
});
