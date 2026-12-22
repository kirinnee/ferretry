import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type Mounted, mount } from '../../support/dom.ts';
import { abovePack, INES, mockupPack, PACK_NOW, TOBI, usageOffPack } from '../../support/pack-fixtures.ts';
import { mockUi, testClock } from '../../support/ui-doubles.tsx';
import { steeredClock } from '../../support/timers.ts';

mockUi();
const { ancestorsOf, figuresOf, membersOf, treeOf, treeWithAbove } = await import('../../../../app/lib/pack-model.ts');
const { layoutTree } = await import('../../../../app/features/pack-tree/tree-layout.ts');
const { PhoneList } = await import('../../../../app/features/pack-tree/phone-list.tsx');
const { TreeCanvas } = await import('../../../../app/features/pack-tree/tree-canvas.tsx');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
beforeEach(() => {
  testClock.impl = steeredClock(PACK_NOW);
});

describe('the ferrets above the asked one', () => {
  const table = abovePack();
  const above = ancestorsOf(table);
  const members = membersOf(table);
  const tree = treeWithAbove(above, members);

  it('hangs them as a chain from the oldest down to the asked ferret, which stays "here"', () => {
    expect(tree.root).toBe('f-ada');
    expect(tree.here).toBe('f-mara');
    expect(tree.nodes.get('f-ada')?.children).toEqual(['f-bea']);
    expect(tree.nodes.get('f-bea')?.children).toEqual(['f-mara']);
    expect(tree.nodes.get('f-mara')?.children).toEqual(['f-tobi', 'f-odo']);
  });
  it('is the plain tree when nothing is above, and never draws a ferret twice', () => {
    expect(treeWithAbove([], membersOf(mockupPack())).root).toBe('f-mara');
    const twice = treeWithAbove([...above, { ...INES, id: 'f-mara' }], members);
    expect([...twice.nodes.keys()].filter(key => key === 'f-mara')).toHaveLength(1);
  });
  it('lays the chain out to the LEFT of the asked ferret, one column per level', () => {
    const laid = layoutTree(tree.root, tree.nodes);
    const x = new Map(laid.nodes.map(node => [node.id, node.x]));
    expect(x.get('f-ada') ?? 0).toBeLessThan(x.get('f-bea') ?? 0);
    expect(x.get('f-bea') ?? 0).toBeLessThan(x.get('f-mara') ?? 0);
    expect(x.get('f-mara') ?? 0).toBeLessThan(x.get('f-tobi') ?? 0);
    expect(laid.links.some(link => link.from === 'f-bea' && link.to === 'f-mara')).toBe(true);
  });
  it('does not count them in the pack: members stay the asked ferret and what is below it', () => {
    expect(members.map(member => member.id)).toEqual(['f-mara', 'f-tobi', 'f-ines', 'f-wren', 'f-odo']);
  });
});

describe('what a card says of a ferret’s work', () => {
  it('writes turns, tokens in and out, the cache share and the context in plain words', () => {
    const figures = figuresOf(TOBI);
    expect(figures.turns).toBe('9 turns');
    expect(figures.tokens).toBe('8.05M in · 75.0k out');
    expect(figures.cached).toBe('91% of input from cache');
    expect(figures.context).toBe('context 84% now');
    expect(figures.why).toBeUndefined();
  });
  it('says "not measured" and why, never a zero', () => {
    const figures = figuresOf(usageOffPack().rows[0] as typeof TOBI);
    expect(figures.turns).toBe('turns not measured');
    expect(figures.tokens).toBe('tokens not measured');
    expect(figures.why).toContain('Usage is off');
  });
  it('says the figures are not shown to this device when the caller may not read them', () => {
    const bea = ancestorsOf(abovePack())[1] as ReturnType<typeof ancestorsOf>[number];
    expect(figuresOf(bea).why).toBe('Not shown to this device.');
    expect(figuresOf(bea).turns).toBe('turns not shown');
    expect(figuresOf(bea).tokens).toBe('tokens not shown');
    expect(figuresOf(bea).context).toBe('context not shown');
  });
  it('marks every figure of a partly read session as a floor', () => {
    const partial = {
      ...TOBI,
      spend: { ...(TOBI.spend as NonNullable<typeof TOBI.spend>), partial: 'still being read' },
    };
    expect(figuresOf(partial).turns).toBe('≥9 turns');
    expect(figuresOf(partial).tokens.startsWith('≥')).toBe(true);
  });
});

describe('the canvas with ferrets above', () => {
  const table = abovePack();
  const tree = treeWithAbove(ancestorsOf(table), membersOf(table));
  const canvas = () => (
    <TreeCanvas here={tree.here} limit={150} nodes={tree.nodes} nowMs={PACK_NOW} onOpen={() => {}} root={tree.root} />
  );
  it('draws every ferret, an arrow on every line, and says "You are here" on the asked ferret only', async () => {
    view = await mount(canvas());
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(7);
    expect(view.container.querySelectorAll('svg.fy-pk-links path[marker-end]')).toHaveLength(6);
    expect(view.container.querySelector('svg.fy-pk-links marker')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
    expect(view.container.querySelector('[data-pack-node="f-mara"] [data-pack-here]')?.textContent).toContain(
      'You are here',
    );
  });
  it('says in words who started each ferret, and shows its turns, tokens and context', async () => {
    view = await mount(canvas());
    const mara = view.container.querySelector('[data-pack-node="f-mara"]')?.textContent ?? '';
    expect(mara).toContain('started by bea');
    expect(mara).toContain('9 turns');
    expect(mara).toContain('7.97M in · 70.2k out');
    expect(mara).toContain('context 81% now');
    expect(view.container.querySelector('[data-pack-node="f-ada"]')?.textContent).not.toContain('started by');
    expect(view.container.querySelector('[data-pack-node="f-bea"]')?.textContent).toContain('not shown');
    expect(view.container.querySelector('[data-pack-node="f-mara"]')?.getAttribute('aria-label')).toContain(
      'you are here, started by bea',
    );
  });
});

describe('the phone list with ferrets above', () => {
  it('lists them first, indented, with a "started by" line on every ferret that was started', async () => {
    const table = abovePack();
    const members = membersOf(table);
    const depths = new Map(members.map((member, index) => [member.id, index === 0 ? 0 : member.depth] as const));
    view = await mount(
      <PhoneList above={ancestorsOf(table)} depths={depths} members={members} onOpen={() => {}} onReport={() => {}} />,
    );
    const rows = [...view.container.querySelectorAll('[data-pack-row]')].map(row => row.getAttribute('data-pack-row'));
    expect(rows.slice(0, 3)).toEqual(['f-ada', 'f-bea', 'f-mara']);
    const by = (id: string) =>
      view?.container.querySelector(`[data-pack-row="${id}"] [data-pack-started-by]`)?.textContent;
    expect(by('f-ada')).toBeUndefined();
    expect(by('f-bea')).toContain('started by ada');
    expect(by('f-mara')).toContain('started by bea');
    const chip = (id: string) => view?.container.querySelector(`[data-pack-row="${id}"] [data-pack-here]`)?.textContent;
    expect(chip('f-mara')).toBe('You are here');
    expect(chip('f-bea')).toBeUndefined();
    // Every row says its turns, tokens and context in plain words, or that they are not shown.
    const figures = (id: string) =>
      view?.container.querySelector(`[data-pack-row="${id}"] [data-pack-figures]`)?.textContent;
    expect(figures('f-mara')).toBe('9 turns · 7.97M in · 70.2k out · context 81% now');
    expect(figures('f-bea')).toBe('turns not shown · tokens not shown · context not shown');
    expect(by('f-tobi')).toContain('started by mara');
  });
});

describe('the tree without ancestors', () => {
  it('is what it was', () => {
    const plain = treeOf(membersOf(mockupPack()));
    const same = treeWithAbove([], membersOf(mockupPack()));
    expect(same.root).toBe(plain.root);
    expect([...same.nodes.keys()]).toEqual([...plain.nodes.keys()]);
  });
});

describe('the list with nothing above', () => {
  it('still says "You are here" on the asked ferret, and shows each row’s figures', async () => {
    const members = membersOf(mockupPack());
    view = await mount(
      <PhoneList
        depths={new Map(members.map(member => [member.id, member.depth] as const))}
        members={members}
        onOpen={() => {}}
        onReport={() => {}}
      />,
    );
    expect(view.container.querySelectorAll('[data-pack-here]')).toHaveLength(1);
    expect(view.container.querySelector('[data-pack-row="f-mara"] [data-pack-here]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-pack-figures]')).toHaveLength(5);
  });
});
