/** A press, a hover or an arrow key on a bar says its quarter hour, hour or day and its credits (Status, the spending bars). Invented numbers only. */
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
  quarters: Array.from({ length: 96 }, (_, index) => (index === 95 ? 0.5 : 0)),
  hours: Array.from({ length: 24 }, (_, index) => (index === 23 ? 0.6 : 0)),
  days: Array.from({ length: 14 }, (_, index) => (index === 13 ? 4 : 0)),
  quarterLabels: Array.from({ length: 96 }, (_, index) => `Quarter ${String(index)}`),
  hourLabels: Array.from({ length: 24 }, (_, index) => `Hour ${String(index)}`),
  dayLabels: Array.from({ length: 14 }, (_, index) => (index === 13 ? 'Today' : `Day ${String(index)}`)),
  quarterFrom: 90,
  hourFrom: 20,
  dayFrom: 0,
  unit: '1 credit = a week of a $20 plan (Claude Pro, Codex Plus)',
  words: credits => `${String(credits)} credits`,
  sized: true,
};
const draw = (): ReactTestRenderer =>
  render(<StatusMakers burn={new Map([['claude', burn]])} kinds={[kind]} rows={[row]} />);
const step = (tree: ReactTestRenderer, id: 'quarter' | 'hour' | 'day') =>
  act(() => {
    tree.root.findAll(node => node.type === 'input' && node.props.value === id)[0]?.props.onChange();
  });
const group = (tree: ReactTestRenderer) =>
  tree.root.findAll(node => node.props.role === 'group' && node.type === 'div' && node.props.tabIndex === 0)[0];
const bars = (tree: ReactTestRenderer) =>
  group(tree)?.findAll(node => node.type === 'span' && node.props.className === 'fy-status__bar') ?? [];
const said = (tree: ReactTestRenderer): string =>
  String(tree.root.findAll(node => node.props['data-status-burn-pick'] !== undefined)[0]?.children.join('') ?? '');
const key = (tree: ReactTestRenderer, name: string) =>
  act(() => {
    group(tree)?.props.onKeyDown({ key: name, preventDefault: () => undefined });
  });

describe('a bar says its step and its credits', () => {
  it('one row of bars at a time, the hour first; the switch holds 15 min, Hour and Day and moves the row', () => {
    const tree = draw();
    expect(tree.root.findAll(node => node.type === 'input').map(node => node.props.value)).toEqual([
      'quarter',
      'hour',
      'day',
    ]);
    expect(bars(tree)).toHaveLength(24);
    step(tree, 'quarter');
    expect(bars(tree)).toHaveLength(96);
    step(tree, 'day');
    expect(bars(tree)).toHaveLength(14);
  });
  it('each row is one tab stop, and says nothing until a bar is picked; every bar has the words as its title', () => {
    const tree = draw();
    expect(group(tree)?.props.tabIndex).toBe(0);
    expect(said(tree)).toBe('');
    expect(bars(tree)[23]?.props.title).toBe('Hour 23: 0.6 credits');
    step(tree, 'day');
    expect(bars(tree)[13]?.props.title).toBe('Today: 4 credits');
    step(tree, 'quarter');
    expect(bars(tree)[95]?.props.title).toBe('Quarter 95: 0.5 credits');
  });
  it('a hover or a press picks the bar and says it; leaving takes it away', () => {
    const tree = draw();
    step(tree, 'day');
    act(() => bars(tree)[13]?.props.onMouseEnter());
    expect(said(tree)).toBe('Today: 4 credits');
    expect(bars(tree)[13]?.props['data-picked']).toBe('');
    act(() => group(tree)?.props.onMouseLeave());
    expect(said(tree)).toBe('');
    act(() => bars(tree)[3]?.props.onPointerDown());
    expect(said(tree)).toBe('Day 3: nothing used');
  });
  it('a bar before the first reading says "not read", never "nothing used", at every step', () => {
    const tree = draw();
    act(() => bars(tree)[5]?.props.onMouseEnter());
    expect(said(tree)).toBe('Hour 5: not read');
    step(tree, 'quarter');
    act(() => bars(tree)[89]?.props.onMouseEnter());
    expect(said(tree)).toBe('Quarter 89: not read');
    act(() => bars(tree)[90]?.props.onMouseEnter());
    expect(said(tree)).toBe('Quarter 90: nothing used');
  });
  it('the keyboard: focus lands on the newest bar, the arrows walk, Home and End jump, Escape and leaving clear', () => {
    const tree = draw();
    step(tree, 'day');
    act(() => group(tree)?.props.onFocus());
    expect(said(tree)).toBe('Today: 4 credits');
    key(tree, 'ArrowLeft');
    expect(said(tree)).toBe('Day 12: nothing used');
    key(tree, 'Home');
    expect(said(tree)).toBe('Day 0: nothing used');
    key(tree, 'ArrowLeft');
    expect(said(tree)).toBe('Day 0: nothing used');
    key(tree, 'End');
    key(tree, 'ArrowRight');
    expect(said(tree)).toBe('Today: 4 credits');
    key(tree, 'x');
    expect(said(tree)).toBe('Today: 4 credits');
    key(tree, 'Escape');
    expect(said(tree)).toBe('');
    act(() => group(tree)?.props.onFocus());
    act(() => group(tree)?.props.onBlur());
    expect(said(tree)).toBe('');
  });
  it('the first left arrow with nothing picked lands on the newest bar', () => {
    const tree = draw();
    key(tree, 'ArrowLeft');
    expect(said(tree)).toBe('Hour 23: 0.6 credits');
  });
});
