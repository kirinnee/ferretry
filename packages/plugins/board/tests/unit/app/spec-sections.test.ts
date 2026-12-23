/**
 * A SPEC CUT INTO SECTIONS and compared with an older text (`app/lib/spec-sections.ts`), and the record of which text this device last read
 * (`app/lib/item-work-read.ts`): the pieces behind "what changed since the last version, section by section" in an item's spec tab.
 */

import { describe, expect, it } from 'bun:test';
import { type ReadKeeper, noteRead } from '../../../app/lib/item-work-read.ts';
import { diffSections, splitSections } from '../../../app/lib/spec-sections.ts';

const V1 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA round lid.\n\n## Handle\n\nWood.\n';
const V2 = '# Kettle\n\nBoils water.\n\n## Lid\n\nA square lid.\n\n## Spout\n\nLong.\n';

describe('splitSections', () => {
  it('cuts at headings, keeps the opening text, and ignores a heading inside a fenced block', () => {
    const sections = splitSections('Intro words\n\n# One\n\n```\n# not a heading\n```\n\n## Two\n\nbody');
    expect(sections.map(section => section.heading)).toEqual(['', 'One', 'Two']);
    expect(sections[1]?.text).toContain('# not a heading');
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
});

const keeper = (): ReadKeeper & { readonly map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) };
};

describe('noteRead', () => {
  it('compares with the last older version read, and keeps that comparison when the same version is read again', () => {
    const store = keeper();
    expect(noteRead(store, 'F1', { version: 1, markdown: V1 })).toBeNull();
    expect(noteRead(store, 'F1', { version: 2, markdown: V2 })).toEqual({ version: 1, markdown: V1 });
    expect(noteRead(store, 'F1', { version: 2, markdown: V2 })).toEqual({ version: 1, markdown: V1 });
  });
  it('keeps each task apart, never overwrites a newer read with an older one, and survives a broken record or no storage', () => {
    const store = keeper();
    noteRead(store, 'F1', { version: 3, markdown: 'c' });
    expect(noteRead(store, 'F1', { version: 2, markdown: 'b' })).toBeNull();
    expect(noteRead(store, 'F2', { version: 1, markdown: 'x' })).toBeNull();
    store.map.set('fy-board:item-work:spec:F1', '{not json');
    expect(noteRead(store, 'F1', { version: 4, markdown: 'd' })).toBeNull();
    expect(noteRead(null, 'F1', { version: 1, markdown: 'a' })).toBeNull();
  });
  it('costs only the comparison when the store refuses a write', () => {
    const refusing: ReadKeeper = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(noteRead(refusing, 'F1', { version: 1, markdown: 'a' })).toBeNull();
  });
});
