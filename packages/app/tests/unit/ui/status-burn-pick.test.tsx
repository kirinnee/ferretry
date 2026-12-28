/** A press, a hover or an arrow key on a bar says its hour or day and its number (Status, the spending bars). Invented numbers only. */
import { beforeAll, describe, expect, it } from 'bun:test';
import { ensureDom, render } from '@ferretry/app/testing';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import {
  type StatusBurnView,
  type StatusKindView,
  StatusMakers,
  type StatusRowView,
} from '../../../src/ui/status-view.tsx';

beforeAll(() => {
  ensureDom();
});

const kind: StatusKindView = { id: 'claude', label: 'Claude', percent: 35, of: 1, leftOut: [] };
const row: StatusRowView = { id: 'ada', kindId: 'claude', screen: { name: 'ada' }, counts: true, week: 20, usedBy: 0 };
const burn: StatusBurnView = {
  hours: Array.from({ length: 24 }, (_, index) => (index === 23 ? 6 : 0)),
  days: Array.from({ length: 14 }, (_, index) => (index === 13 ? 40 : 0)),
  hourLabels: Array.from({ length: 24 }, (_, index) => `Hour ${String(index)}`),
  dayLabels: Array.from({ length: 14 }, (_, index) => (index === 13 ? 'Today' : `Day ${String(index)}`)),
  hourFrom: 20,
  dayFrom: 0,
  unit: 'one Ultra week',
  unknown: [],
};
const draw = (): ReactTestRenderer =>
  render(<StatusMakers burn={new Map([['claude', burn]])} kinds={[kind]} rows={[row]} />);
const groups = (tree: ReactTestRenderer) =>
  tree.root.findAll(node => node.props.role === 'group' && node.type === 'div');
const bars = (tree: ReactTestRenderer, group: number) =>
  groups(tree)[group]?.findAll(node => node.type === 'span' && node.props.className === 'fy-status__bar') ?? [];
const said = (tree: ReactTestRenderer, group: number): string =>
  String(tree.root.findAll(node => node.props['data-status-burn-pick'] !== undefined)[group]?.children.join('') ?? '');
const key = (tree: ReactTestRenderer, group: number, name: string) =>
  act(() => {
    groups(tree)[group]?.props.onKeyDown({ key: name, preventDefault: () => undefined });
  });

describe('a bar says its hour or day and its number', () => {
  it('each row is one tab stop, and says nothing until a bar is picked; every bar has the words as its title', () => {
    const tree = draw();
    expect(groups(tree)).toHaveLength(2);
    expect(groups(tree)[0]?.props.tabIndex).toBe(0);
    expect(said(tree, 0)).toBe('');
    expect(bars(tree, 0)[23]?.props.title).toBe('Hour 23: 6% of one Ultra week');
    expect(bars(tree, 1)[13]?.props.title).toBe('Today: 40% of one Ultra week');
  });
  it('a hover or a press picks the bar and says it; leaving takes it away', () => {
    const tree = draw();
    act(() => bars(tree, 1)[13]?.props.onMouseEnter());
    expect(said(tree, 1)).toBe('Today: 40% of one Ultra week');
    expect(bars(tree, 1)[13]?.props['data-picked']).toBe('');
    act(() => groups(tree)[1]?.props.onMouseLeave());
    expect(said(tree, 1)).toBe('');
    act(() => bars(tree, 1)[3]?.props.onPointerDown());
    expect(said(tree, 1)).toBe('Day 3: nothing used');
  });
  it('a bar before the first reading says "not read", never "nothing used"', () => {
    const tree = draw();
    act(() => bars(tree, 0)[5]?.props.onMouseEnter());
    expect(said(tree, 0)).toBe('Hour 5: not read');
  });
  it('the keyboard: focus lands on the newest bar, the arrows walk, Home and End jump, Escape and leaving clear', () => {
    const tree = draw();
    act(() => groups(tree)[1]?.props.onFocus());
    expect(said(tree, 1)).toBe('Today: 40% of one Ultra week');
    key(tree, 1, 'ArrowLeft');
    expect(said(tree, 1)).toBe('Day 12: nothing used');
    key(tree, 1, 'Home');
    expect(said(tree, 1)).toBe('Day 0: nothing used');
    key(tree, 1, 'ArrowLeft');
    expect(said(tree, 1)).toBe('Day 0: nothing used');
    key(tree, 1, 'End');
    key(tree, 1, 'ArrowRight');
    expect(said(tree, 1)).toBe('Today: 40% of one Ultra week');
    key(tree, 1, 'x');
    expect(said(tree, 1)).toBe('Today: 40% of one Ultra week');
    key(tree, 1, 'Escape');
    expect(said(tree, 1)).toBe('');
    act(() => groups(tree)[1]?.props.onFocus());
    act(() => groups(tree)[1]?.props.onBlur());
    expect(said(tree, 1)).toBe('');
  });
  it('the first left arrow with nothing picked lands on the newest bar', () => {
    const tree = draw();
    key(tree, 0, 'ArrowLeft');
    expect(said(tree, 0)).toBe('Hour 23: 6% of one Ultra week');
  });
});
