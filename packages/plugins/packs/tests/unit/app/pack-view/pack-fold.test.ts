/** The order and the folding of the one Pack page, as pure functions: no DOM, no clock. */
import { describe, expect, it } from 'bun:test';
import type { PackRow, PackSelfRow } from '../../../../contract/index.ts';
import { belowOf, branchesOf, openAll, packTree, startOpen, withToggled } from '../../../../app/lib/pack-fold.ts';

const lead: PackSelfRow = {
  id: 'lead',
  name: 'mara',
  depth: 0,
  model: 'claude-opus-5-5',
  state: 'running',
  ferretState: 'working',
};
const row = (id: string, parent: string, state: PackRow['state'] = 'running'): PackRow => ({
  id,
  name: id,
  depth: 1,
  parent,
  model: 'claude-sonnet-5-5',
  state,
  ferretState: state === 'ended' ? 'stopped' : 'working',
});
const names = (branches: readonly { member: { id: string } }[]) => branches.map(b => b.member.id);

describe('the first row under this ferret', () => {
  it('lists only the ferrets it started itself, needs-you first, then working, waiting, ended, each in table order', () => {
    const rows = [
      row('e1', 'lead', 'ended'),
      row('w1', 'lead', 'waiting'),
      row('r1', 'lead'),
      row('n1', 'lead', 'needs-you'),
      row('r2', 'lead'),
      row('n2', 'lead', 'needs-you'),
      row('deep', 'r1'),
    ];
    const { here, first } = branchesOf([lead, ...rows], new Set());
    expect(here?.id).toBe('lead');
    expect(names(first)).toEqual(['n1', 'n2', 'r1', 'r2', 'w1', 'e1']);
  });
  it('shows no deeper ferret while nothing is open, and says how many are below each card', () => {
    const { first } = branchesOf([lead, row('a', 'lead'), row('b', 'a'), row('c', 'a')], new Set());
    expect(first[0]?.kids).toEqual([]);
    expect(first[0]?.count).toBe(2);
    expect(first[0]?.open).toBe(false);
  });
  it('marks a folded branch when ANY ferret below it needs you, however deep', () => {
    const { first } = branchesOf(
      [lead, row('a', 'lead'), row('b', 'a'), row('c', 'b', 'needs-you'), row('d', 'lead')],
      new Set(),
    );
    expect(first.map(b => [b.member.id, b.needsBelow])).toEqual([
      ['a', true],
      ['d', false],
    ]);
  });
  it('an ended branch with a live ferret below it keeps the live one reachable (the fold shows it)', () => {
    const { first } = branchesOf([lead, row('a', 'lead', 'ended'), row('b', 'a')], new Set(['a']));
    expect(names(first[0]?.kids ?? [])).toEqual(['b']);
  });
});

describe('opening a branch', () => {
  const rows = [lead, row('a', 'lead'), row('b', 'a'), row('c', 'a', 'needs-you'), row('d', 'b'), row('e', 'b')];
  it('shows the ones it started, in the same order, and a third level folds the same way', () => {
    const open = withToggled(new Set(), 'a');
    const { first } = branchesOf(rows, open);
    expect(names(first[0]?.kids ?? [])).toEqual(['c', 'b']);
    expect(first[0]?.open).toBe(true);
    const b = first[0]?.kids.find(k => k.member.id === 'b');
    expect(b?.kids).toEqual([]);
    expect(b?.count).toBe(2);
    const deeper = branchesOf(rows, withToggled(open, 'b'));
    expect(names(deeper.first[0]?.kids.find(k => k.member.id === 'b')?.kids ?? [])).toEqual(['d', 'e']);
  });
  it('toggling twice closes it again, and never changes the set it was given', () => {
    const start: ReadonlySet<string> = new Set();
    const opened = withToggled(start, 'a');
    expect(opened.has('a')).toBe(true);
    expect(start.size).toBe(0);
    expect(withToggled(opened, 'a').has('a')).toBe(false);
  });
  it('an open branch stays open when the same ferrets are read again with new figures', () => {
    const open = withToggled(new Set(), 'a');
    const again = rows.map(member => ({ ...member, name: `${member.name}!` }));
    expect(branchesOf(again, open).first[0]?.open).toBe(true);
    expect(branchesOf(again, open).first[0]?.kids.length).toBe(2);
  });
  it('an open id that is no longer in the pack is ignored, not an error', () => {
    expect(branchesOf(rows, withToggled(new Set(), 'gone')).first.length).toBe(1);
  });
});

describe('how many are below a card', () => {
  const rows = [lead, row('a', 'lead'), row('b', 'a'), row('c', 'b'), row('d', 'b'), row('e', 'lead')];
  it('counts every ferret under it at any depth, and the ferrets it started itself', () => {
    const { first } = branchesOf(rows, new Set());
    expect(first.map(b => [b.member.id, b.count, b.below])).toEqual([
      ['a', 1, 3],
      ['e', 0, 0],
    ]);
  });
  it('opens exactly the branches that have ferrets under them, never the lead', () => {
    expect([...openAll(rows)].sort()).toEqual(['a', 'b']);
  });
  it('says how many it left out when only some cards are drawn, counting what an open branch would have drawn', () => {
    const open = withToggled(withToggled(new Set(), 'a'), 'b');
    const all = branchesOf(rows, open);
    expect(all.drawn).toBe(5);
    expect(all.held).toBe(0);
    const cut = branchesOf(rows, open, 3);
    expect(cut.drawn).toBe(3);
    expect(cut.held).toBe(2);
  });
});

describe('a table that is not a tidy tree', () => {
  it('cuts a ferret that names itself as its parent, and hangs one whose lead is missing from the lead', () => {
    const { first } = branchesOf([lead, row('x', 'x'), row('y', 'nobody')], new Set());
    expect(names(first)).toEqual(['x', 'y']);
  });
  it('a pack of only the lead has an empty first row', () => {
    expect(branchesOf([lead], new Set()).first).toEqual([]);
  });
  it('150 ferrets are one pass: folded branches are not walked into branch objects', () => {
    const many = [
      lead,
      ...Array.from({ length: 10 }, (_, i) => row(`h${i}`, 'lead')),
      ...Array.from({ length: 140 }, (_, i) => row(`k${i}`, `h${i % 10}`)),
    ];
    const { first } = branchesOf(many, new Set());
    expect(first.length).toBe(10);
    expect(first.every(b => b.kids.length === 0 && b.count === 14)).toBe(true);
  });
});

describe('the whole family as one tree for the canvas', () => {
  const above = (id: string): PackSelfRow => ({ ...lead, id, name: id, depth: 0 });
  const rows = [
    row('e1', 'lead', 'ended'),
    row('r1', 'lead'),
    row('n1', 'lead', 'needs-you'),
    row('deep', 'r1'),
    row('deeper', 'deep'),
  ];
  it('hangs the ferrets above as a chain from the oldest down to this ferret, children in the page order', () => {
    const tree = packTree([above('ben'), above('rhea')], [lead, ...rows]);
    expect(tree.root).toBe('ben');
    expect(tree.here).toBe('lead');
    expect(tree.nodes.get('ben')?.children).toEqual(['rhea']);
    expect(tree.nodes.get('rhea')?.children).toEqual(['lead']);
    expect(tree.nodes.get('lead')?.children).toEqual(['n1', 'r1', 'e1']);
  });
  it('starts at this ferret with nothing above when no ferret is above', () => {
    const tree = packTree([], [lead, ...rows]);
    expect(tree.root).toBe('lead');
    expect(packTree([], []).root).toBeUndefined();
  });
  it('does not draw a ferret above twice when it is also a member', () => {
    const tree = packTree([above('r1')], [lead, ...rows]);
    expect(tree.root).toBe('lead');
    expect([...tree.nodes.keys()].filter(id => id === 'r1')).toHaveLength(1);
  });
  it('counts everyone under a ferret at any depth, and whether one of them needs you', () => {
    const tree = packTree([], [lead, ...rows]);
    const below = belowOf(tree);
    expect(below.get('lead')).toEqual({ below: 5, needsBelow: true });
    expect(below.get('r1')).toEqual({ below: 2, needsBelow: false });
    expect(below.get('deeper')).toEqual({ below: 0, needsBelow: false });
  });
  it('opens at first only the ferrets above and this one, so its own children show and nothing deeper', () => {
    const tree = packTree([above('ben'), above('rhea')], [lead, ...rows]);
    expect([...startOpen(tree)]).toEqual(['ben', 'rhea', 'lead']);
    expect([...startOpen(packTree([], [lead, ...rows]))]).toEqual(['lead']);
  });
});

describe('many helpers: the waiting ones fold into one chip', () => {
  const kids = (n: number, state: PackRow['state']) =>
    Array.from({ length: n }, (_, i) => row(`${state}${i}`, 'lead', state));
  it('gives a ferret with more than eight children one last child, "+N waiting", that hides the waiting ones and what is under them', () => {
    const rows = [
      ...kids(3, 'running'),
      ...kids(6, 'waiting'),
      row('under', 'waiting0', 'running'),
      row('end', 'lead', 'ended'),
    ];
    const tree = packTree([], [lead, ...rows]);
    const lastKid = tree.nodes.get('lead')?.children.at(-1);
    expect(lastKid).toBe('more:lead');
    expect(tree.nodes.get('more:lead')?.more).toEqual({ count: 7, word: 'waiting', parent: 'lead' });
    expect(tree.nodes.get('lead')?.children).toEqual(['running0', 'running1', 'running2', 'end', 'more:lead']);
    expect(tree.nodes.has('waiting0')).toBe(false);
    expect(tree.nodes.has('under')).toBe(false);
    expect(belowOf(tree).get('lead')?.below).toBe(4 + 7);
  });
  it('never folds a ferret that needs you, nor one with a ferret below it that does', () => {
    const rows = [
      ...kids(4, 'running'),
      ...kids(4, 'waiting'),
      row('ask', 'waiting1', 'needs-you'),
      row('direct', 'lead', 'needs-you'),
    ];
    const tree = packTree([], [lead, ...rows]);
    expect(tree.nodes.get('more:lead')?.more?.count).toBe(3);
    expect(tree.nodes.has('direct')).toBe(true);
    expect(tree.nodes.has('waiting1')).toBe(true);
    expect(tree.nodes.has('ask')).toBe(true);
  });
  it('folds nothing for eight children or fewer, or for one lonely waiting ferret', () => {
    expect(packTree([], [lead, ...kids(8, 'waiting')]).nodes.has('more:lead')).toBe(false);
    expect(packTree([], [lead, ...kids(7, 'running'), ...kids(2, 'waiting').slice(0, 1)]).nodes.has('more:lead')).toBe(
      false,
    );
    const many = [lead, ...kids(5, 'running'), ...kids(5, 'waiting')];
    expect(packTree([], many).nodes.has('more:lead')).toBe(true);
  });
  it('once the reader unfolded them every child is drawn and the chip stays last, saying it folds them again, hiding and adding nothing', () => {
    const many = [lead, ...kids(5, 'running'), ...kids(5, 'waiting')];
    const folded = packTree([], many);
    const open = packTree([], many, new Set(['lead']));
    expect(open.nodes.get('lead')?.children).toHaveLength(11);
    expect(open.nodes.get('lead')?.children.at(-1)).toBe('more:lead');
    expect(open.nodes.get('more:lead')?.more).toEqual({ count: 5, word: 'waiting', parent: 'lead', open: true });
    expect(belowOf(open).get('lead')?.below).toBe(10);
    expect(belowOf(folded).get('lead')?.below).toBe(5 + 5);
  });
});
