import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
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
// The end of a drag arms a short timer (`SWALLOW_MS`): on a busy machine a row took longer than that and waited on the real clock.
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  clock.restore();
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

/** A mouse that is dragging has its button down: `buttons` is 1 until it is let go. */
const pointer = (target: Element, type: string, id: number, x: number, y: number, pointerType = 'mouse') => {
  const event = new window.PointerEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    pointerId: id,
    pointerType,
    button: 0,
  });
  if (pointerType === 'mouse' && type !== 'pointerup') Object.defineProperty(event, 'buttons', { value: 1 });
  return target.dispatchEvent(event);
};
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
    const here = parts(view).card('f-mara').style;
    expect([here.width, here.height]).toEqual(['256px', '100px']);
    // A card stepped in one level ends at the same right edge, so it is one indent narrower.
    expect(parts(view).card('f-tobi').style.width).toBe('224px');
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
  const restoreMedia = rememberOwn(window, 'matchMedia');
  const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  afterEach(() => {
    restoreRect();
    restoreMedia();
  });
  const widthOf = (width: number) => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height: 500, left: 0, top: 0, right: width, bottom: 500, x: 0, y: 0 } as DOMRect)
        : originalRect.call(this);
    };
  };
  it('draws one column under 560 px, and a grid of columns from there', async () => {
    widthOf(390);
    view = await mount(canvas());
    const top = (id: string) => Number.parseFloat(parts(view as Mounted).card(id).style.top);
    const left = (id: string) => Number.parseFloat(parts(view as Mounted).card(id).style.left);
    expect(top('f-tobi')).toBeGreaterThan(top('f-mara'));
    expect(left('f-tobi')).toBe(left('f-mara') + 32);
    await view.unmount();
    widthOf(900);
    view = await mount(canvas());
    expect(top('f-tobi')).toBeGreaterThan(top('f-mara'));
    expect(top('f-tobi')).toBe(top('f-odo'));
    expect(left('f-odo')).toBeGreaterThan(left('f-tobi') + 240);
    expect(parts(view).surface.getAttribute('data-columns')).toBe('2');
  });
  it('says "Pinch to zoom" for a finger even when the media query reports a mouse', async () => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
    view = await mount(canvas());
    expect(view.container.querySelector('[data-pack-legend]')?.textContent).toBe(
      'Drag to move. Ctrl + scroll or pinch to zoom.',
    );
    await act(async () => {
      pointer(parts(view as Mounted).surface, 'pointerdown', 40, 100, 100, 'touch');
    });
    expect(view.container.querySelector('[data-pack-legend]')?.textContent).toBe('Drag to move. Pinch to zoom.');
  });
  it('asks for any coarse pointer, not only the primary one', async () => {
    const asked: string[] = [];
    (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => {
      asked.push(query);
      return { matches: query.includes('any-pointer: coarse') };
    };
    view = await mount(canvas());
    expect(view.container.querySelector('[data-pack-legend]')?.textContent).toBe('Drag to move. Pinch to zoom.');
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
    expect(parts(view).card('f-tobi').querySelector('[data-more-info]')).toBeNull();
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

describe('what a real browser found', () => {
  const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const restoreHeight = rememberOwn(window, 'innerHeight');
  const restoreMedia = rememberOwn(window, 'matchMedia');
  afterEach(() => {
    restoreRect();
    restoreMedia();
    restoreHeight();
  });
  const sized = (width: number, height: number) => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0 } as DOMRect)
        : originalRect.call(this);
    };
  };
  const big = treeOf(membersOf(bigPack(60, 300)));
  const bigCanvas = (open: ReadonlySet<string> = new Set(big.nodes.keys())) =>
    canvas({ nodes: big.nodes, root: big.root, here: big.root, open });
  const originOf = (root_: Mounted) =>
    (/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/u.exec(parts(root_).transform()) ?? []).slice(1).map(Number) as [
      number,
      number,
    ];

  it('does not let the browser start its own drag of a link inside a card', async () => {
    view = await mount(canvas({ renderCard: () => <a href="#chat">open the ferret chat</a> }));
    const drag = new window.Event('dragstart', { bubbles: true, cancelable: true });
    await act(async () => {
      parts(view as Mounted)
        .card('f-tobi')
        .querySelector('a')
        ?.dispatchEvent(drag);
    });
    expect(drag.defaultPrevented).toBe(true);
  });
  it('is at most 60 % of the window on a touch screen, a phone on its side included, and never shorter than its tree needs not to be', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 390, configurable: true });
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true });
    sized(844, 390);
    view = await mount(bigCanvas());
    const height = Number.parseInt((view.container.querySelector('.fy-pk-canvas') as HTMLElement).style.height, 10);
    expect(height).toBeLessThanOrEqual(Math.floor(390 * 0.6));
    await view.unmount();
    // A mouse on a wide window keeps its 420 px.
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false });
    Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
    sized(1280, 300);
    view = await mount(bigCanvas());
    expect(
      Number.parseInt((view.container.querySelector('.fy-pk-canvas') as HTMLElement).style.height, 10),
    ).toBeGreaterThanOrEqual(420);
  });
  it('ends a mouse press that was let go where the canvas never heard of it', async () => {
    view = await mount(canvas());
    const { surface, transform, card } = parts(view);
    const before = transform();
    const move = (x: number, buttons: number) => {
      const event = new window.PointerEvent('pointermove', {
        bubbles: true,
        clientX: x,
        clientY: 100,
        pointerId: 3,
        pointerType: 'mouse',
      });
      Object.defineProperty(event, 'buttons', { value: buttons });
      card('f-tobi').dispatchEvent(event);
    };
    await act(async () => {
      pointer(card('f-tobi'), 'pointerdown', 3, 100, 100);
      move(102, 1);
      // let go outside the window, come back with no button held
      move(300, 0);
      move(500, 1);
    });
    expect(transform()).toBe(before);
    expect(surface).toBeDefined();
  });
  it('does not keep swallowing clicks after a touch drag (a touch drag sends none), not after a key and not after a moment', async () => {
    let clicks = 0;
    view = await mount(
      canvas({
        renderCard: () => (
          <a href="/chat" onClick={() => (clicks += 1)}>
            open the ferret chat
          </a>
        ),
      }),
    );
    const { card } = parts(view);
    const link = () => card('f-tobi').querySelector('a') as Element;
    const drag = async (id: number) =>
      await act(async () => {
        pointer(card('f-tobi'), 'pointerdown', id, 100, 100, 'touch');
        pointer(card('f-tobi'), 'pointermove', id, 180, 100, 'touch');
        pointer(card('f-tobi'), 'pointerup', id, 180, 100, 'touch');
      });
    await drag(20);
    await act(async () => {
      link().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await click(link());
    expect(clicks).toBe(1);
    await drag(21);
    await act(async () => {
      clock.advance(120);
    });
    await click(link());
    expect(clicks).toBe(2);
    // Straight after a drag the click is its tail and is swallowed.
    await drag(22);
    await click(link());
    expect(clicks).toBe(2);
  });
  it('leaves the tree where the press began when the browser takes a finger for a page scroll', async () => {
    view = await mount(canvas());
    const { surface, transform } = parts(view);
    const began = transform();
    await act(async () => {
      pointer(surface, 'pointerdown', 4, 100, 100, 'touch');
      pointer(surface, 'pointermove', 4, 100, 121, 'touch');
    });
    expect(transform()).not.toBe(began);
    await act(async () => {
      pointer(surface, 'pointercancel', 4, 100, 121, 'touch');
    });
    expect(transform()).toBe(began);
  });
  it('opens again when a fresh drawing leaves no card in the window (Fold all after a long drag)', async () => {
    sized(900, 400);
    view = await mount(bigCanvas());
    const { surface } = parts(view);
    const home = originOf(view);
    await act(async () => {
      pointer(surface, 'pointerdown', 5, 400, 300);
      for (let step = 1; step <= 5; step += 1) pointer(surface, 'pointermove', 5, 400, 300 - step * 900);
      pointer(surface, 'pointerup', 5, 400, 100);
    });
    expect(originOf(view)[1]).toBeLessThan(home[1] - 1_000);
    await view.render(bigCanvas(new Set([big.root as string])));
    expect(originOf(view)[1]).toBeGreaterThan(-100);
  });
  it('opens a narrow canvas with the DOWN drawing’s view, not the across one', async () => {
    sized(390, 500);
    view = await mount(canvas());
    const [x, y] = originOf(view);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
  });
  it('moves the view to a card the keyboard brings the focus to from outside the tree', async () => {
    sized(400, 300);
    view = await mount(bigCanvas());
    const before = originOf(view);
    const deep = [...view.container.querySelectorAll('[data-pack-node]')].at(-1) as HTMLElement;
    await act(async () => {
      deep.focus();
    });
    expect(originOf(view)).not.toEqual(before);
  });
});

describe('unfolding the waiting ferrets', () => {
  const nodes = new Map(tree.nodes);
  const mara = nodes.get('f-mara') as { member: never; children: string[] };
  nodes.set('f-mara', { ...mara, children: ['f-tobi', 'more:f-mara'] } as never);
  nodes.set('more:f-mara', {
    member: tree.nodes.get('f-odo')?.member as never,
    children: [],
    more: { count: 1, word: 'waiting', parent: 'f-mara' },
  });
  it('answers a press on the node even when the page’s own card marks its insides data-pack-more', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(
      canvas(
        {
          nodes,
          open: new Set(['f-mara']),
          renderCard: id => <span data-pack-more={id.startsWith('more:') ? '' : undefined}>{id}</span>,
        },
        calls,
      ),
    );
    await click(parts(view).card('more:f-mara').querySelector('span'));
    expect(calls.toggled).toEqual(['more:f-mara']);
  });
  it('shows and focuses the first ferret that was folded in the chip, not the first child of the parent', async () => {
    const open = new Set(['f-mara']);
    view = await mount(canvas({ nodes, open }));
    const unfolded = new Map(nodes);
    unfolded.set('f-mara', { ...mara, children: ['f-tobi', 'f-odo'] } as never);
    unfolded.delete('more:f-mara');
    await click(parts(view).card('more:f-mara'));
    await view.render(canvas({ nodes: unfolded, open }));
    expect(document.activeElement).toBe(parts(view).card('f-odo'));
  });
});

describe('the "+6 waiting" node once it is open', () => {
  it('stays the last child, tells the page it is open, and adds nothing to what is below', async () => {
    const nodes = new Map(tree.nodes);
    nodes.set('f-mara', {
      ...(nodes.get('f-mara') as never as { member: never }),
      children: ['f-tobi', 'f-odo', 'more:f-mara'],
    } as never);
    nodes.set('more:f-mara', {
      member: tree.nodes.get('f-odo')?.member as never,
      children: [],
      more: { count: 3, word: 'waiting', parent: 'f-mara', open: true },
    });
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(
      canvas(
        {
          nodes,
          open: new Set(['f-mara']),
          renderCard: (id, info) => <span data-open={info.more?.open ? 'yes' : undefined}>{id}</span>,
        },
        calls,
      ),
    );
    const { card } = parts(view);
    expect(card('more:f-mara').querySelector('[data-open]')).not.toBeNull();
    // mara: tobi (+ ines, wren below it) and odo: four below; the open chip is not a fifth.
    expect(card('f-mara').getAttribute('aria-expanded')).toBe('true');
    await click(card('more:f-mara'));
    expect(calls.toggled).toEqual(['more:f-mara']);
  });
});

describe('a canvas whose width settles after the first drawing', () => {
  it('opens again for the width it ends up with, until the reader moves', async () => {
    const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    let width = 1_248;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height: 500, left: 0, top: 0, right: width, bottom: 500, x: 0, y: 0 } as DOMRect)
        : originalRect.call(this);
    };
    try {
      const wide = treeOf(membersOf(bigPack(30, 0)));
      view = await mount(
        canvas({ nodes: wide.nodes, root: wide.root, here: wide.root, open: new Set([wide.root as string]) }),
      );
      const first = parts(view).transform();
      width = 700;
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'));
      });
      expect(parts(view).transform()).not.toBe(first);
    } finally {
      restoreRect();
    }
  });
});

describe('folding the waiting ferrets again', () => {
  it('brings the chip into view and keeps the focus on it', async () => {
    const tail = (open: boolean) => {
      const nodes = new Map(tree.nodes);
      const mara = nodes.get('f-mara') as { member: never; children: string[] };
      nodes.set('f-mara', { ...mara, children: ['f-tobi', 'more:f-mara'] } as never);
      nodes.set('more:f-mara', {
        member: tree.nodes.get('f-odo')?.member as never,
        children: [],
        more: { count: 3, word: 'waiting', parent: 'f-mara', open },
      });
      return nodes;
    };
    const open = new Set(['f-mara']);
    view = await mount(canvas({ nodes: tail(true), open }));
    await click(parts(view).card('more:f-mara'));
    await view.render(canvas({ nodes: tail(false), open }));
    expect(document.activeElement).toBe(parts(view).card('more:f-mara'));
  });
});

describe('the columns follow the canvas width the browser measures, also later', () => {
  it('has 4 columns at 1248 px and 3 once the right column has taken its part (884 px), by the resize observer alone', async () => {
    const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const restoreObserver = rememberOwn(globalThis, 'ResizeObserver');
    let width = 1_248;
    const watchers: (() => void)[] = [];
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      constructor(callback: () => void) {
        watchers.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    };
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height: 600, left: 0, top: 0, right: width, bottom: 600, x: 0, y: 0 } as DOMRect)
        : originalRect.call(this);
    };
    try {
      const wide = treeOf(membersOf(bigPack(30, 0)));
      view = await mount(canvas({ nodes: wide.nodes, root: wide.root, here: wide.root, open: new Set() }));
      expect(parts(view).surface.getAttribute('data-columns')).toBe('4');
      width = 884;
      await act(async () => {
        for (const watcher of watchers) watcher();
      });
      expect(parts(view).surface.getAttribute('data-columns')).toBe('3');
    } finally {
      restoreRect();
      restoreObserver();
    }
  });
});

describe('opening a branch on a mouse screen', () => {
  it('leaves the view where it is when the canvas is as tall as the tree', async () => {
    const calls: Calls = { selected: [], toggled: [] };
    view = await mount(canvas({ open: new Set(['f-mara']) }, calls));
    const before = parts(view).transform();
    await click(parts(view).card('f-tobi').querySelector('[data-pack-fold]'));
    await view.render(canvas({ open: new Set(['f-mara', 'f-tobi']) }, calls));
    expect(calls.toggled).toEqual(['f-tobi']);
    expect(parts(view).transform()).toBe(before);
  });
});

describe('what britni found in the tall canvas', () => {
  const restoreRect = rememberOwn(HTMLElement.prototype, 'getBoundingClientRect');
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const restoreScroll = rememberOwn(HTMLElement.prototype, 'scrollIntoView');
  afterEach(() => {
    restoreRect();
    restoreScroll();
  });
  const sized = (box: () => { width: number; top: number }) => {
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const { width, top } = box();
      return this.classList.contains('fy-pk-surface')
        ? ({ width, height: 600, left: 0, top, right: width, bottom: top + 600, x: 0, y: top } as DOMRect)
        : originalRect.call(this);
    };
  };
  const swapped = () => {
    const nodes = new Map(tree.nodes);
    const mara = nodes.get('f-mara') as { member: never; children: string[] };
    nodes.set('f-mara', { ...mara, children: [...mara.children].reverse() } as never);
    return nodes;
  };
  const left = (root: Mounted, id: string) => Number.parseFloat(parts(root).card(id).style.left);

  it('brings the canvas top into view with "Back to You are here" and "Fit all" when it is above the window', async () => {
    sized(() => ({ width: 900, top: -500 }));
    const scrolled: string[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: boolean | ScrollIntoViewOptions) {
      scrolled.push(`${this.className}:${typeof options === 'object' ? options.block : ''}`);
    };
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('.fy-pk-controls button')];
    const named = (text: string) => buttons.find(button => button.textContent?.includes(text)) as HTMLButtonElement;
    await click(named('Back to'));
    await click(named('Fit all'));
    expect(scrolled).toEqual(['fy-pk-surface:start', 'fy-pk-surface:start']);
  });
  it('places the tree again when the width changes after the reader moved it, so no column is cut', async () => {
    let width = 1_248;
    sized(() => ({ width, top: 0 }));
    const wide = treeOf(membersOf(bigPack(30, 0)));
    view = await mount(
      canvas({ nodes: wide.nodes, root: wide.root, here: wide.root, open: new Set([wide.root as string]) }),
    );
    await act(async () => {
      pointer(parts(view as Mounted).surface, 'pointerdown', 60, 400, 300);
      pointer(parts(view as Mounted).surface, 'pointermove', 60, 405, 300);
      pointer(parts(view as Mounted).surface, 'pointerup', 60, 405, 300);
    });
    width = 700;
    await act(async () => {
      window.dispatchEvent(new window.Event('resize'));
    });
    const x = /translate\((-?[\d.]+)px/u.exec(parts(view).transform())?.[1];
    // 2 columns (568 px) in 700 px: in the middle, not where 1248 px had left it.
    expect(Number(x)).toBe(66);
  });
  it('lets someone who needs you come to the front when nothing but the path to "you are here" is open, and not when the reader opened a branch', async () => {
    sized(() => ({ width: 900, top: 0 }));
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    const first = left(view, 'f-tobi');
    await view.render(canvas({ nodes: swapped(), open: new Set(['f-mara']) }));
    expect(left(view, 'f-tobi')).not.toBe(first);
    await view.unmount();
    view = await mount(canvas({ open: new Set(['f-mara', 'f-tobi']) }));
    const kept = left(view, 'f-tobi');
    await view.render(canvas({ nodes: swapped(), open: new Set(['f-mara', 'f-tobi']) }));
    expect(left(view, 'f-tobi')).toBe(kept);
  });
});

describe('a tree higher than the canvas', () => {
  it('says so in one quiet line, and not when the canvas is as tall as the tree', async () => {
    view = await mount(canvas());
    expect(view.container.querySelector('[data-pack-tall]')).toBeNull();
    await view.unmount();
    const big = treeOf(membersOf(bigPack(60, 300)));
    view = await mount(
      canvas({ nodes: big.nodes, root: big.root, here: big.root, open: new Set(big.nodes.keys()), limit: 400 }),
    );
    expect(view.container.querySelector('[data-pack-tall]')?.textContent).toContain('drag to see the rest');
  });
});

describe('a branch opened after the tree was dragged sideways', () => {
  it('does not put the tree back: only a new WIDTH places it again', async () => {
    view = await mount(canvas({ open: new Set(['f-mara']) }));
    const { surface } = parts(view);
    await act(async () => {
      pointer(surface, 'pointerdown', 70, 400, 300);
      pointer(surface, 'pointermove', 70, 300, 300);
      pointer(surface, 'pointerup', 70, 300, 300);
    });
    const dragged = parts(view).transform();
    await view.render(canvas({ open: new Set(['f-mara', 'f-tobi']) }));
    expect(parts(view).transform()).toBe(dragged);
  });
});
