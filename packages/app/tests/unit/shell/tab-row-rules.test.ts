import { describe, expect, it } from 'bun:test';
import { fileKindOf } from '../../../src/shell/file-kind.ts';
import { statusOf, statusWord } from '../../../src/shell/tab-glyphs.tsx';
import { closeTargets, splitForQuestion } from '../../../src/shell/tab-close-plan.ts';
import { arrowScrollBy, scrollEdges, wheelScrollDelta } from '../../../src/shell/tab-row-scroll.ts';
import { WorkspaceInstances } from '../../../src/shell/workspace-instances.ts';

const tabs = [
  { key: 'chat', label: 'Chat' },
  { key: 'a', label: 'a', inUse: true },
  { key: 'b', label: 'b' },
  { key: 'c', label: 'c', status: 'needs-you' as const },
  { key: 'd', label: 'd', state: 'ended' as const, inUse: true },
];
describe('file icons by kind', () => {
  it('maps a name or extension to one kind, and anything else to a plain file', () => {
    const kinds = [
      'src/a.ts',
      'x.json',
      'README.md',
      'p.PNG',
      'a.tar',
      'run.sh',
      'd.csv',
      'bun.lock',
      'package-lock.json',
      'LICENSE',
      'noext',
      'a.zzz',
    ];
    expect(kinds.map(fileKindOf)).toEqual([
      'code',
      'data',
      'text',
      'image',
      'archive',
      'shell',
      'spreadsheet',
      'lock',
      'lock',
      'text',
      'file',
      'file',
    ]);
  });
});
describe('the tab row scroll rules', () => {
  const row = { scrollLeft: 100, scrollWidth: 600, clientWidth: 200 };
  it('shows an edge only where tabs are hidden, and none on a row that fits', () => {
    expect(scrollEdges(row)).toEqual({ start: true, end: true });
    expect(scrollEdges({ ...row, scrollLeft: 0 })).toEqual({ start: false, end: true });
    expect(scrollEdges({ ...row, scrollLeft: 400 })).toEqual({ start: true, end: false });
    expect(scrollEdges({ scrollLeft: 0, scrollWidth: 200, clientWidth: 200 })).toEqual({ start: false, end: false });
  });
  it('turns a vertical wheel sideways, and leaves sideways, ctrl, a short row and a row at its end alone', () => {
    const wheel = { deltaX: 0, deltaY: 40, deltaMode: 0, ctrlKey: false };
    expect(wheelScrollDelta(wheel, row)).toBe(40);
    expect(wheelScrollDelta({ ...wheel, deltaMode: 1 }, row)).toBe(640);
    expect(wheelScrollDelta({ ...wheel, deltaX: 60 }, row)).toBeNull();
    expect(wheelScrollDelta({ ...wheel, ctrlKey: true }, row)).toBeNull();
    expect(wheelScrollDelta(wheel, { ...row, scrollWidth: 200 })).toBeNull();
    expect(wheelScrollDelta(wheel, { ...row, scrollLeft: 400 })).toBeNull();
    expect(wheelScrollDelta({ ...wheel, deltaY: -40 }, { ...row, scrollLeft: 0 })).toBeNull();
    expect(arrowScrollBy(-1, 250)).toBe(-200);
  });
});
describe('what the close menu closes', () => {
  it('never lists Chat, and cuts the row at the tab it was opened on', () => {
    expect(closeTargets(tabs, 'b', 'others')).toEqual(['a', 'c', 'd']);
    expect(closeTargets(tabs, 'b', 'before')).toEqual(['a']);
    expect(closeTargets(tabs, 'b', 'after')).toEqual(['c', 'd']);
    expect(closeTargets(tabs, 'chat', 'before')).toEqual([]);
    expect(closeTargets(tabs, 'chat', 'all')).toEqual(['a', 'b', 'c', 'd']);
    expect(closeTargets(tabs, 'gone', 'after'), 'the tab the menu opened on is gone').toEqual([]);
  });
  it('names the tabs in use or waiting on the person, never an ended one', () => {
    const { named, quiet } = splitForQuestion(tabs, ['a', 'b', 'c', 'd']);
    expect([named.map(tab => tab.key), quiet.map(tab => tab.key)]).toEqual([
      ['a', 'c'],
      ['b', 'd'],
    ]);
  });
});
describe('a tab holding text nobody saved', () => {
  it('is named by the one question, and has its own mark and words (not the working spinner)', () => {
    const unsaved = { key: 'e', label: 'e', status: 'unsaved' as const };
    expect(splitForQuestion([...tabs, unsaved], ['b', 'e']).named.map(tab => tab.key)).toEqual(['e']);
    expect(statusOf(unsaved)).toBe('unsaved');
    expect(statusWord('unsaved')).toBe('Unsaved changes');
    expect(statusWord('working')).not.toBe(statusWord('unsaved'));
  });
});
describe('closing several tabs', () => {
  it('reports a refused close of a tab the person already said yes to, but not a plain Keep it', async () => {
    const store = new WorkspaceInstances();
    for (const key of ['a', 'b']) store.open({ key, panel: 'p', label: key }, { select: () => {}, close: () => false });
    const failures = await store.closeMany(['a', 'b'], new Set(['a']));
    expect(failures.map(failure => failure.key)).toEqual(['a']);
  });
  it('closes the active tab last, hands the asked ones the flag, and keeps one that fails', async () => {
    const store = new WorkspaceInstances();
    const seen: [string, unknown][] = [];
    for (const key of ['a', 'b', 'c'])
      store.open(
        { key, panel: 'p', label: key },
        {
          select: () => {},
          close: options => {
            seen.push([key, options]);
            if (key === 'c') throw new Error('refused');
          },
        },
      );
    store.select('a');
    const failures = await store.closeMany(['a', 'b', 'c'], new Set(['b']));
    expect(seen).toEqual([
      ['b', { asked: true }],
      ['c', undefined],
      ['a', undefined],
    ]);
    expect(failures).toEqual([{ key: 'c', message: 'refused' }]);
    expect(store.list().map(tab => tab.key)).toEqual(['c']);
    expect(store.active()).toBe('c');
  });
});
