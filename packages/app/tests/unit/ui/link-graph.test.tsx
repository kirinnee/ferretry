import { describe, expect, it } from 'bun:test';
import { LinkGraph, type LinkGraphNode } from '../../../src/ui/link-graph.tsx';
import { mount } from '../../support/dom.ts';

const node = (id: string, value: number | null = 1): LinkGraphNode => ({
  id,
  label: id,
  value,
  text: value === null ? 'unpriced' : `$${String(value)}`,
});
const show = (nodes: readonly LinkGraphNode[], links: readonly { from: string; to: string }[]) => (
  <LinkGraph format={value => `$${String(value)}`} links={links} nodes={nodes} title="Who started whom" />
);
const dots = (container: HTMLElement) => [...container.querySelectorAll('circle')];

describe('LinkGraph', () => {
  it('draws area in proportion to value and an unknown value as the smallest hollow dot', async () => {
    const links = [
      { from: 'root', to: 'kid' },
      { from: 'root', to: 'lost' },
    ];
    const view = await mount(show([node('root', 4), node('kid', 1), node('lost', null)], links));
    const [root, kid, lost] = dots(view.container).map(dot => Number(dot.getAttribute('r')));
    expect((root ?? 0) ** 2 / (kid ?? 1) ** 2).toBeCloseTo(4, 5);
    expect(lost).toBe(3);
    expect(dots(view.container)[2]?.getAttribute('fill')).toBe('var(--bg)');
    expect(view.container.textContent).toContain('lost: unpriced, started by root');
    await view.unmount();
  });

  it('survives a cycle and a link to a node that is not there', async () => {
    const links = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' },
      { from: 'ghost', to: 'c' },
    ];
    const view = await mount(show([node('a'), node('b'), node('c')], links));
    expect(dots(view.container)).toHaveLength(3);
    await view.unmount();
  });

  it('draws 40 nodes and says how many are left', async () => {
    const nodes = Array.from({ length: 41 }, (_, n) => node(`n${String(n)}`));
    const view = await mount(show(nodes, []));
    expect(dots(view.container)).toHaveLength(40);
    expect(view.container.textContent).toContain('1 more is not drawn');
    await view.unmount();
  });

  it('keeps every ancestor of a drawn node and counts what is left, past 40 nodes', async () => {
    const kids = Array.from({ length: 44 }, (_, n) => node(`kid-${String(n)}`, n + 1));
    const nodes = [...kids, node('lead', null), node('root', null)];
    const links = [{ from: 'root', to: 'lead' }, ...kids.map(kid => ({ from: 'lead', to: kid.id }))];
    const view = await mount(show(nodes, links));
    // 40 largest kids, and the lead and the root above them, which are the oldest and so last in the list.
    expect(dots(view.container)).toHaveLength(42);
    expect(view.container.querySelectorAll('path')).toHaveLength(41);
    expect(view.container.textContent).toContain('lead: unpriced, started by root');
    expect(view.container.textContent).toContain('4 more are not drawn');
    await view.unmount();
  });
});
