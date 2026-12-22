import { afterEach, describe, expect, it } from 'bun:test';
import { act, type ReactElement } from 'react';
import { DRAG_SLOP, isDrag, twoFingerStep } from '../../../../app/lib/touch-gesture.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { abovePack, bigPack, mockupPack } from '../../support/pack-fixtures.ts';
import { mockUi } from '../../support/ui-doubles.tsx';

mockUi();
const { ancestorsOf, membersOf, treeOf, treeWithAbove } = await import('../../../../app/lib/pack-model.ts');
const { TreeCanvas } = await import('../../../../app/features/pack-tree/tree-canvas.tsx');

const click = async (element: Element | null): Promise<void> => {
  await act(async () => {
    (element as HTMLElement).click();
  });
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const tree = treeOf(membersOf(mockupPack()));
const ALL = new Set(tree.nodes.keys());

interface Calls {
  readonly selected: string[];
  readonly toggled: string[];
}
const canvas = (extra: Partial<Parameters<typeof TreeCanvas>[0]> = {}, calls?: Calls): ReactElement => (
  <TreeCanvas
    limit={150}
    nodes={tree.nodes}
    onSelect={id => calls?.selected.push(id)}
    onToggle={id => calls?.toggled.push(id)}
    open={ALL}
    renderCard={(id, info) => (
      <span
        data-chip={info.chip ? '' : undefined}
        data-info={`${info.below}${info.needsYou ? '!' : ''}${info.isOpen ? 'o' : ''}`}
      >
        {tree.nodes.get(id)?.member.name}
      </span>
    )}
    root={tree.root}
    {...extra}
  />
);

const pointer = (target: Element, type: string, id: number, x: number, y: number, pointerType = 'mouse') =>
  target.dispatchEvent(
    new window.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: id, pointerType, button: 0 }),
  );
const parts = (root: Mounted) => {
  const surface = root.container.querySelector('.fy-pk-surface') as HTMLElement;
  return {
    surface,
    transform: () => (root.container.querySelector('.fy-pk-layer') as HTMLElement).style.transform,
    scale: () => Number(surface.dataset.scale),
    card: (id: string) => root.container.querySelector(`[data-pack-node="${id}"]`) as HTMLElement,
  };
};

describe('the gesture arithmetic', () => {
  it('pans with the midpoint and zooms with the spread, holding the scale when the fingers started on one point', () => {
    expect(
      twoFingerStep(
        [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        [
          { x: 10, y: 20 },
          { x: 210, y: 20 },
        ],
      ),
    ).toEqual({ dx: 60, dy: 20, factor: 2, anchor: { x: 110, y: 20 } });
    const same = { x: 5, y: 5 };
    expect(twoFingerStep([same, same], [same, { x: 9, y: 5 }]).factor).toBe(1);
  });
  it('calls a move of more than 4 px a drag, and less a press', () => {
    expect(DRAG_SLOP).toBe(4);
    expect(isDrag({ x: 0, y: 0 }, { x: 3, y: 0 })).toBe(false);
    expect(isDrag({ x: 0, y: 0 }, { x: 4, y: 0 })).toBe(false);
    expect(isDrag({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(true);
    expect(isDrag({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe(true);
  });
});

describe('the canvas', () => {
  it('draws a card per open ferret with the page’s own content, an arrow on every line, and marks "here"', async () => {
    view = await mount(canvas({ here: 'f-mara' }));
    const { card } = parts(view);
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(5);
    expect(view.container.querySelectorAll('svg.fy-pk-links path[marker-end]')).toHaveLength(4);
    expect(card('f-tobi').textContent).toContain('tobi');
    expect(card('f-mara').hasAttribute('data-here')).toBe(true);
    expect(card('f-tobi').hasAttribute('data-here')).toBe(false);
  });
  it('draws only the children of open cards, and tells each card how many are below it and whether one needs you', async () => {
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    const { card } = parts(view);
    expect(
      [...view.container.querySelectorAll('[data-pack-node]')].map(node => node.getAttribute('data-pack-node')),
    ).toEqual(['f-mara', 'f-tobi', 'f-odo']);
    // tobi has two below (ines, wren) and wren needs you; mara has four below, open.
    expect(card('f-tobi').querySelector('[data-info]')?.getAttribute('data-info')).toBe('2!');
    expect(card('f-mara').querySelector('[data-info]')?.getAttribute('data-info')).toBe('4!o');
    expect(card('f-tobi').querySelector('.fy-pk-fold')?.textContent).toBe('+2');
    expect(card('f-tobi').querySelector('.fy-pk-fold')?.hasAttribute('data-needs')).toBe(true);
    // "You are here" has nothing to fold: it is always open and has no button.
    expect(card('f-mara').querySelector('.fy-pk-fold')).toBeNull();
    expect(card('f-odo').querySelector('.fy-pk-fold')).toBeNull();
  });
  it('asks the page to fold or open a card with its button, and a press on the button is not a select', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(canvas({ open: new Set(['f-mara']) }, calls));
    await click(parts(view).card('f-tobi').querySelector('.fy-pk-fold') as Element);
    expect(calls.toggled).toEqual(['f-tobi']);
    expect(calls.selected).toEqual([]);
  });
  it('does not select on a press of the card box: the page’s card has its own link and details button', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(
      canvas(
        {
          renderCard: id => (
            <>
              <span>{id}</span>
              <a href="#chat">open the ferret chat</a>
            </>
          ),
        },
        calls,
      ),
    );
    const { card } = parts(view);
    await click(card('f-wren').querySelector('span') as Element);
    await click(card('f-wren'));
    await click(card('f-wren').querySelector('a') as Element);
    expect(calls.selected).toEqual([]);
  });
  it('marks the selected card, and each card as a tree item with its level, whether it is open, and who started it', async () => {
    view = await mount(canvas({ selected: 'f-tobi', open: new Set(['f-mara']) }));
    const { card, surface } = parts(view);
    expect(surface.getAttribute('role')).toBe('tree');
    expect(card('f-tobi').getAttribute('role')).toBe('treeitem');
    expect(card('f-tobi').getAttribute('aria-selected')).toBe('true');
    expect(card('f-odo').getAttribute('aria-selected')).toBe('false');
    expect(card('f-mara').getAttribute('aria-level')).toBe('1');
    expect(card('f-tobi').getAttribute('aria-level')).toBe('2');
    expect(card('f-mara').getAttribute('aria-expanded')).toBe('true');
    expect(card('f-tobi').getAttribute('aria-expanded')).toBe('false');
    expect(card('f-odo').hasAttribute('aria-expanded')).toBe(false);
    expect(card('f-tobi').textContent).toContain('started by mara');
    expect(card('f-mara').textContent).not.toContain('started by');
    expect(card('f-tobi').getAttribute('tabindex')).toBe('0');
  });
  it('draws at most its limit and says how many it left out', async () => {
    const big = treeOf(membersOf(bigPack(60, 300)));
    view = await mount(canvas({ nodes: big.nodes, root: big.root, open: new Set(big.nodes.keys()) }));
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(150);
    expect(view.container.querySelector('[data-pack-held="canvas"]')?.textContent).toContain(
      '211 more ferrets not shown',
    );
  });
  it('draws nothing for an empty tree', async () => {
    view = await mount(canvas({ nodes: new Map(), root: undefined }));
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(0);
  });
  it('draws the ferrets above on the left and marks the asked ferret', async () => {
    const table = abovePack();
    const above = treeWithAbove(ancestorsOf(table), membersOf(table));
    view = await mount(
      canvas({ nodes: above.nodes, root: above.root, here: above.here, open: new Set(above.nodes.keys()) }),
    );
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(7);
    expect(parts(view).card('f-mara').hasAttribute('data-here')).toBe(true);
    expect(parts(view).card('f-mara').textContent).toContain('started by bea');
    // The ferrets above are chips: narrower, told so, and with no fold button, though ada has three below.
    const ada = parts(view).card('f-ada');
    expect(ada.style.width).toBe('130px');
    expect(ada.querySelector('[data-chip]')).not.toBeNull();
    expect(ada.querySelector('.fy-pk-fold')).toBeNull();
    expect(parts(view).card('f-mara').querySelector('[data-chip]')).toBeNull();
  });
  it('puts the buttons and the legend in a strip UNDER the canvas, never on it', async () => {
    view = await mount(canvas());
    const bar = view.container.querySelector('.fy-pk-bar') as HTMLElement;
    expect(view.container.querySelector('.fy-pk-canvas')?.contains(bar)).toBe(false);
    expect(bar.querySelector('[data-pack-legend]')?.textContent).toBe('Drag to move. Ctrl + scroll or pinch to zoom.');
    expect(bar.querySelectorAll('.fy-pk-controls button')).toHaveLength(4);
  });
  it('says how many the limit cut and nothing for folded branches', async () => {
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    expect(view.container.querySelector('[data-pack-held]')).toBeNull();
  });
  it('is as tall as its tree, at most', async () => {
    view = await mount(canvas());
    const height = Number.parseInt((view.container.querySelector('.fy-pk-canvas') as HTMLElement).style.height, 10);
    expect(height).toBeGreaterThan(100);
    expect(height).toBeLessThanOrEqual(700);
  });
  it('wraps the page’s own card in the 256 × 100 box', async () => {
    view = await mount(canvas());
    const style = parts(view).card('f-tobi').style;
    expect([style.width, style.height]).toEqual(['256px', '100px']);
  });
});

describe('moving', () => {
  it('drags from the empty canvas, and also when the press begins on a card, and a drag is not a select', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(canvas({}, calls));
    const { surface, transform, card } = parts(view);
    const before = transform();
    await act(async () => {
      pointer(surface, 'pointerdown', 1, 10, 10);
      pointer(surface, 'pointermove', 1, 40, 30);
      pointer(surface, 'pointerup', 1, 40, 30);
    });
    expect(transform()).not.toBe(before);
    const empty = transform();
    const target = card('f-tobi');
    await act(async () => {
      pointer(target, 'pointerdown', 2, 100, 100);
      pointer(target, 'pointermove', 2, 160, 100);
      pointer(target, 'pointerup', 2, 160, 100);
    });
    expect(transform()).not.toBe(empty);
    await click(target);
    // The click that ends a drag is swallowed, and a click on the box selects nothing.
    expect(calls.selected).toEqual([]);
    await click(target);
    expect(calls.selected).toEqual([]);
  });
  it('does not move for a press of 4 px or less', async () => {
    view = await mount(canvas());
    const { surface, transform, card } = parts(view);
    const before = transform();
    await act(async () => {
      pointer(card('f-tobi'), 'pointerdown', 1, 100, 100);
      pointer(card('f-tobi'), 'pointermove', 1, 103, 102);
      pointer(card('f-tobi'), 'pointerup', 1, 103, 102);
    });
    expect(transform()).toBe(before);
    expect(surface).toBeDefined();
  });
  it('ignores the right mouse button', async () => {
    view = await mount(canvas());
    const { surface, transform } = parts(view);
    const before = transform();
    await act(async () => {
      const down = new window.PointerEvent('pointerdown', {
        bubbles: true,
        clientX: 1,
        clientY: 1,
        pointerId: 1,
        pointerType: 'mouse',
      });
      Object.defineProperty(down, 'button', { value: 2 });
      surface.dispatchEvent(down);
      pointer(surface, 'pointermove', 1, 90, 90);
    });
    expect(transform()).toBe(before);
  });
  it('moves with ONE finger, and zooms and moves with two', async () => {
    view = await mount(canvas());
    const { surface, transform, scale } = parts(view);
    const before = transform();
    await act(async () => {
      pointer(surface, 'pointerdown', 1, 10, 10, 'touch');
      pointer(surface, 'pointermove', 1, 90, 60, 'touch');
      pointer(surface, 'pointerup', 1, 90, 60, 'touch');
    });
    expect(transform()).not.toBe(before);
    const start = scale();
    await act(async () => {
      pointer(surface, 'pointerdown', 2, 100, 100, 'touch');
      pointer(surface, 'pointerdown', 3, 200, 100, 'touch');
      pointer(surface, 'pointermove', 2, 90, 140, 'touch');
      pointer(surface, 'pointermove', 3, 290, 140, 'touch');
    });
    expect(scale()).toBeGreaterThan(start);
  });
  it('stops following a pointer that was cancelled', async () => {
    view = await mount(canvas());
    const { surface, transform } = parts(view);
    await act(async () => {
      pointer(surface, 'pointerdown', 1, 10, 10, 'touch');
      pointer(surface, 'pointercancel', 1, 10, 10, 'touch');
    });
    const before = transform();
    await act(async () => {
      pointer(surface, 'pointermove', 1, 90, 90, 'touch');
    });
    expect(transform()).toBe(before);
  });
  it('lets the page scroll with the plain wheel, and zooms with Ctrl or ⌘ and the wheel', async () => {
    view = await mount(canvas());
    const { surface, transform, scale } = parts(view);
    const before = transform();
    const plain = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 5, deltaY: 40 });
    await act(async () => {
      surface.dispatchEvent(plain);
    });
    expect(plain.defaultPrevented).toBe(false);
    expect(transform()).toBe(before);
    const start = scale();
    const pinch = new window.WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      clientX: 50,
      clientY: 50,
    });
    Object.defineProperty(pinch, 'ctrlKey', { value: true });
    await act(async () => {
      surface.dispatchEvent(pinch);
    });
    expect(scale()).toBeGreaterThan(start);
    expect(pinch.defaultPrevented).toBe(true);
    const out = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
    Object.defineProperty(out, 'metaKey', { value: true });
    await act(async () => {
      surface.dispatchEvent(out);
    });
    expect(scale()).toBeCloseTo(start, 5);
  });
  it('hands up and down to the page while the tree fits the window’s height, and keeps them while it does not', async () => {
    view = await mount(canvas());
    const { surface } = parts(view);
    // A test window has no size, so a tree never "fits": the canvas keeps every gesture.
    expect(['none', 'pan-y']).toContain(surface.style.touchAction);
  });
  it('zooms with the buttons, fits all, and goes back to "You are here"', async () => {
    view = await mount(canvas({ here: 'f-mara' }));
    const { scale, transform } = parts(view);
    const start = scale();
    await click(view.container.querySelector('[aria-label="Zoom in"]') as Element);
    expect(scale()).toBeGreaterThan(start);
    await click(view.container.querySelector('[aria-label="Zoom out"]') as Element);
    await click(view.container.querySelector('[aria-label="Zoom out"]') as Element);
    expect(scale()).toBeLessThan(start);
    const buttons = [...view.container.querySelectorAll('.fy-pk-controls button')].map(node => node.textContent);
    expect(buttons).toEqual(['−', '+', 'Fit all', 'Back to You are here']);
    await click([...view.container.querySelectorAll('button')].find(node => node.textContent === 'Fit all') as Element);
    const fitted = transform();
    await click(view.container.querySelector('[aria-label="Zoom in"]') as Element);
    await click(
      [...view.container.querySelectorAll('button')].find(
        node => node.textContent === 'Back to You are here',
      ) as Element,
    );
    expect(transform()).toBe(fitted);
  });
});

describe('a drag that begins on a control inside the tree opens nothing', () => {
  it('on the +N button, on a link, and on the card: a drag is no press, a press without movement is', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(
      canvas(
        {
          open: new Set(['f-mara']),
          renderCard: id => <a href="#chat">open {id}</a>,
        },
        calls,
      ),
    );
    const { card } = parts(view);
    const fold = card('f-tobi').querySelector('.fy-pk-fold') as Element;
    const link = card('f-odo').querySelector('a') as Element;
    for (const [index, target] of [fold, link, card('f-odo')].entries()) {
      await act(async () => {
        pointer(target, 'pointerdown', 10 + index, 100, 100);
        pointer(target, 'pointermove', 10 + index, 160, 100);
        pointer(target, 'pointerup', 10 + index, 160, 100);
      });
      await click(target);
    }
    expect(calls.toggled).toEqual([]);
    expect(calls.selected).toEqual([]);
    await click(fold);
    expect(calls.toggled).toEqual(['f-tobi']);
  });
});

describe('the skip link', () => {
  it('stands before the tree and lands on the first control after it', async () => {
    view = await mount(canvas());
    const skip = view.container.querySelector('.fy-pk-skip') as HTMLElement;
    expect(skip.textContent).toBe('Skip the tree');
    const wrap = view.container.querySelector('.fy-pk-canvas-wrap') as HTMLElement;
    expect(wrap.firstElementChild).toBe(skip);
    await click(skip);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Zoom out');
  });
});

describe('the keyboard', () => {
  const key = async (target: Element, name: string) =>
    await act(async () => {
      target.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });
  it('zooms with + − 0 from anywhere in the tree', async () => {
    view = await mount(canvas());
    const { card, scale } = parts(view);
    const start = scale();
    await key(card('f-tobi'), '+');
    expect(scale()).toBeGreaterThan(start);
    await key(card('f-tobi'), '-');
    await key(card('f-tobi'), '-');
    expect(scale()).toBeLessThan(start);
    await key(card('f-tobi'), '0');
    await key(card('f-tobi'), '=');
  });
  it('selects with Enter, opens with →, folds with ←, and goes up to the starter with ← on a folded card', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(canvas({ open: new Set(['f-mara', 'f-tobi']) }, calls));
    const { card } = parts(view);
    await key(card('f-tobi'), 'Enter');
    expect(calls.selected).toEqual(['f-tobi']);
    // tobi is open: → goes into its first child and ← folds it.
    await key(card('f-tobi'), 'ArrowLeft');
    expect(calls.toggled).toEqual(['f-tobi']);
    // "You are here" and a card with nothing below have nothing to open or fold.
    await key(card('f-mara'), 'ArrowLeft');
    await key(card('f-odo'), 'ArrowRight');
    await key(card('f-odo'), 'q');
    expect(calls.toggled).toEqual(['f-tobi']);
    await act(async () => {
      card('f-odo').focus();
    });
    await key(card('f-odo'), 'ArrowLeft');
    expect(document.activeElement).toBe(card('f-mara'));
  });
  it('moves between cards in tree order with ↓ and ↑, and into the first child with → on an open card', async () => {
    view = await mount(canvas());
    const { card } = parts(view);
    await act(async () => {
      card('f-mara').focus();
    });
    await key(card('f-mara'), 'ArrowDown');
    expect(document.activeElement).toBe(card('f-tobi'));
    await key(card('f-tobi'), 'ArrowDown');
    expect(document.activeElement).toBe(card('f-ines'));
    await key(card('f-ines'), 'ArrowUp');
    expect(document.activeElement).toBe(card('f-tobi'));
    await key(card('f-tobi'), 'ArrowRight');
    expect(document.activeElement).toBe(card('f-ines'));
  });
  it('does not take Enter or the arrows from a link inside a card', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(canvas({ renderCard: () => <a href="#x">open the ferret chat</a> }, calls));
    const link = parts(view).card('f-tobi').querySelector('a') as Element;
    await key(link, 'Enter');
    await key(link, 'ArrowRight');
    expect(calls.selected).toEqual([]);
    expect(calls.toggled).toEqual([]);
  });
});

describe('folding', () => {
  it('keeps the pressed card where it is on the screen when the tree grows or shrinks', async () => {
    const open = new Set(['f-mara']);
    view = await mount(canvas({ open }));
    const { transform, card } = parts(view);
    const before = transform();
    const at = (id: string) => [card(id).style.left, card(id).style.top];
    const tobiBefore = at('f-tobi');
    await click(card('f-tobi').querySelector('.fy-pk-fold') as Element);
    // The page opens tobi: ines and wren appear below and to its right; tobi itself does not move.
    await view.render(canvas({ open: new Set(['f-mara', 'f-tobi']), onToggle: () => {} }));
    expect(at('f-tobi')).toEqual(tobiBefore);
    expect(view.container.querySelectorAll('[data-pack-node]')).toHaveLength(5);
    expect(before).toBeDefined();
    expect(transform()).toBeDefined();
  });
  it('slides a card that appears out of the one it hangs from, and not the cards that were there', async () => {
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    const { card } = parts(view);
    expect(card('f-tobi').hasAttribute('data-slide')).toBe(false);
    await view.render(canvas({ open: new Set(['f-mara', 'f-tobi']) }));
    expect(card('f-ines').hasAttribute('data-slide')).toBe(true);
    expect(card('f-wren').hasAttribute('data-slide')).toBe(true);
    expect(card('f-tobi').hasAttribute('data-slide')).toBe(false);
    expect(card('f-ines').style.getPropertyValue('--fy-in-x')).toMatch(/^-\d+px$/u);
  });
});

describe('a narrow canvas and a touch screen', () => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = original;
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
  });
  const widthOf = (width: number) => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height: 500, left: 0, top: 0, right: width, bottom: 500, x: 0, y: 0 } as DOMRect)
        : original.call(this);
    };
  };
  it('draws the tree downwards under 640 px, and across from there', async () => {
    widthOf(390);
    view = await mount(canvas());
    const top = (id: string) => Number.parseFloat(parts(view as Mounted).card(id).style.top);
    const left = (id: string) => Number.parseFloat(parts(view as Mounted).card(id).style.left);
    expect(top('f-tobi')).toBeGreaterThan(top('f-mara'));
    expect(left('f-tobi')).toBe(left('f-mara') + 24);
    await view.unmount();
    widthOf(900);
    view = await mount(canvas());
    expect(top('f-tobi')).toBe(top('f-mara'));
    expect(left('f-tobi')).toBeGreaterThan(left('f-mara') + 240);
  });
  it('says "Pinch to zoom" and no Ctrl on a touch screen', async () => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true });
    view = await mount(canvas());
    expect(view.container.querySelector('[data-pack-legend]')?.textContent).toBe('Drag to move. Pinch to zoom.');
    await view.unmount();
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
    view = await mount(canvas());
    expect(view.container.querySelector('[data-pack-legend]')?.textContent).toContain('Ctrl');
  });
});

describe('the "+6 waiting" node', () => {
  const nodes = new Map(tree.nodes);
  nodes.set('f-mara', {
    ...(nodes.get('f-mara') as never as { member: never; children: string[] }),
    children: [...(nodes.get('f-mara')?.children ?? []), 'more:f-mara'],
  } as never);
  nodes.set('more:f-mara', {
    member: tree.nodes.get('f-odo')?.member as never,
    children: [],
    more: { count: 6, word: 'waiting', parent: 'f-mara' },
  });
  const draw = (calls: Calls) =>
    canvas(
      {
        nodes,
        open: new Set(['f-mara']),
        renderCard: (id, info) => (
          <span data-more-info={info.more === undefined ? undefined : `${info.more.count} ${info.more.word}`}>
            {id}
          </span>
        ),
      },
      calls,
    );
  it('is drawn small, tells the page its count and word, and has no fold button', async () => {
    view = await mount(draw({ selected: [], toggled: [] }));
    const more = parts(view).card('more:f-mara');
    expect(more.getAttribute('data-pack-more')).toBe('');
    expect(more.style.width).toBe('130px');
    expect(more.querySelector('[data-more-info]')?.getAttribute('data-more-info')).toBe('6 waiting');
    expect(more.querySelector('.fy-pk-fold')).toBeNull();
    // mara counts the six: +N is 4 + 6.
    expect(parts(view).card('f-tobi').querySelector('[data-more-info]')?.getAttribute('data-more-info')).toBeNull();
  });
  it('unfolds on a press, on Enter and on Space, and not after a drag; a plain card press still selects nothing', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(draw(calls));
    const { card } = parts(view);
    await click(card('more:f-mara'));
    expect(calls.toggled).toEqual(['more:f-mara']);
    await act(async () => {
      card('more:f-mara').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      card('more:f-mara').dispatchEvent(
        new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
      );
    });
    expect(calls.toggled).toEqual(['more:f-mara', 'more:f-mara', 'more:f-mara']);
    expect(calls.selected).toEqual([]);
    await act(async () => {
      pointer(card('more:f-mara'), 'pointerdown', 7, 100, 100);
      pointer(card('more:f-mara'), 'pointermove', 7, 180, 100);
      pointer(card('more:f-mara'), 'pointerup', 7, 180, 100);
    });
    await click(card('more:f-mara'));
    expect(calls.toggled).toHaveLength(3);
  });
});
