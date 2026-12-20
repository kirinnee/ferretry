import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { act } from 'react';
import { claimsTouches, isCanvasTouch, twoFingerStep } from '../../../../app/lib/touch-gesture.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { PACK_NOW, mockupPack } from '../../support/pack-fixtures.ts';
import { mockUi } from '../../support/ui-doubles.tsx';

mockUi();
const { membersOf, treeOf } = await import('../../../../app/lib/pack-model.ts');
const { TreeCanvas } = await import('../../../../app/features/pack-tree/tree-canvas.tsx');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const tree = treeOf(membersOf(mockupPack()));
const draw = () => <TreeCanvas limit={150} nodes={tree.nodes} nowMs={PACK_NOW} onOpen={() => {}} root={tree.root} />;

const pointer = (target: Element, type: string, id: number, x: number, y: number, pointerType = 'touch') =>
  target.dispatchEvent(
    new window.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: id, pointerType }),
  );

describe('two fingers on the tree', () => {
  it('pans with the midpoint and zooms with the spread', () => {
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
  });
  it('holds the scale when the fingers started on one point', () => {
    const same = { x: 5, y: 5 };
    expect(twoFingerStep([same, same], [same, { x: 9, y: 5 }]).factor).toBe(1);
  });
});

describe('the one rule for a canvas touch', () => {
  it('is a canvas touch anywhere but on a control, and claims only when every finger of two or more is one', () => {
    const control = document.createElement('div');
    control.setAttribute('data-pack-control', '');
    const inside = document.createElement('button');
    control.append(inside);
    const card = document.createElement('button');
    expect(isCanvasTouch(card)).toBe(true);
    expect(isCanvasTouch(inside)).toBe(false);
    expect(isCanvasTouch(null)).toBe(true);
    expect(claimsTouches([{ target: card }])).toBe(false);
    expect(claimsTouches([{ target: card }, { target: card }])).toBe(true);
    expect(claimsTouches([{ target: card }, { target: inside }])).toBe(false);
    expect(claimsTouches([{}, {}])).toBe(true);
  });
});

describe('touch on the canvas', () => {
  const state = (root: Mounted) => {
    const frame = root.container.querySelector('[data-pack-canvas]') as HTMLElement;
    return {
      frame,
      transform: () => (root.container.querySelector('.fy-pk-layer') as HTMLElement).style.transform,
      scale: () => Number(frame.dataset.scale),
    };
  };
  it('leaves one finger to the page: it neither pans the tree nor is cancelled', async () => {
    view = await mount(draw());
    const { frame, transform } = state(view);
    const before = transform();
    await act(async () => {
      pointer(frame, 'pointerdown', 1, 10, 10);
      pointer(frame, 'pointermove', 1, 90, 160);
      pointer(frame, 'pointerup', 1, 90, 160);
    });
    expect(transform()).toBe(before);
    const move = new window.TouchEvent('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(move, 'touches', { value: [{}] });
    frame.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(false);
  });
  it('pans and zooms with two fingers, and claims their moves from the browser', async () => {
    view = await mount(draw());
    const { frame, transform, scale } = state(view);
    const before = transform();
    const start = scale();
    await act(async () => {
      pointer(frame, 'pointerdown', 1, 100, 100);
      pointer(frame, 'pointerdown', 2, 200, 100);
      pointer(frame, 'pointermove', 1, 90, 140);
      pointer(frame, 'pointermove', 2, 290, 140);
    });
    expect(transform()).not.toBe(before);
    expect(scale()).toBeGreaterThan(start);
    const move = new window.TouchEvent('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(move, 'touches', { value: [{}, {}] });
    frame.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    const late = new window.TouchEvent('touchmove', { bubbles: true, cancelable: false });
    Object.defineProperty(late, 'touches', { value: [{}, {}] });
    frame.dispatchEvent(late);
    expect(late.defaultPrevented).toBe(false);
  });
  it('stops the gesture when a finger lifts, and ignores a third and a move of an unknown finger', async () => {
    view = await mount(draw());
    const { frame, transform } = state(view);
    await act(async () => {
      pointer(frame, 'pointerdown', 1, 100, 100);
      pointer(frame, 'pointerdown', 2, 200, 100);
      pointer(frame, 'pointerup', 2, 200, 100);
    });
    const settled = transform();
    await act(async () => {
      pointer(frame, 'pointermove', 1, 10, 10);
      pointer(frame, 'pointermove', 9, 10, 10);
      pointer(frame, 'pointerdown', 2, 200, 100);
      pointer(frame, 'pointerdown', 3, 300, 100);
      pointer(frame, 'pointermove', 3, 340, 100);
    });
    expect(transform()).toBe(settled);
  });
  it('follows a gesture that starts on a card, and claims its moves from the browser by the same rule', async () => {
    view = await mount(draw());
    const { frame, transform, scale } = state(view);
    const card = view.container.querySelector('[data-pack-node="f-tobi"]') as HTMLElement;
    const other = view.container.querySelector('[data-pack-node="f-wren"]') as HTMLElement;
    const before = transform();
    const start = scale();
    await act(async () => {
      pointer(card, 'pointerdown', 1, 100, 100);
      pointer(other, 'pointerdown', 2, 200, 100);
      pointer(card, 'pointermove', 1, 90, 140);
      pointer(other, 'pointermove', 2, 290, 140);
    });
    expect(transform()).not.toBe(before);
    expect(scale()).toBeGreaterThan(start);
    const move = new window.TouchEvent('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(move, 'touches', { value: [{ target: card }, { target: other }] });
    card.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
  });
  it('does not track or claim a finger that is on a control, so the buttons still tap', async () => {
    view = await mount(draw());
    const { frame, transform } = state(view);
    const control = view.container.querySelector('[data-pack-control] button') as HTMLElement;
    const before = transform();
    await act(async () => {
      pointer(control, 'pointerdown', 1, 100, 100);
      pointer(frame, 'pointerdown', 2, 200, 100);
      pointer(frame, 'pointermove', 2, 260, 100);
    });
    expect(transform()).toBe(before);
    const move = new window.TouchEvent('touchmove', { bubbles: true, cancelable: true });
    Object.defineProperty(move, 'touches', { value: [{ target: control }, { target: frame }] });
    frame.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(false);
  });
  it('still opens a card on a tap, and does not open one on the tail of a two-finger gesture', async () => {
    const opened: string[] = [];
    const now = spyOn(performance, 'now');
    try {
      now.mockReturnValue(10_000);
      view = await mount(
        <TreeCanvas limit={150} nodes={tree.nodes} nowMs={PACK_NOW} onOpen={id => opened.push(id)} root={tree.root} />,
      );
      const { frame } = state(view);
      const card = view.container.querySelector('[data-pack-node="f-tobi"]') as HTMLElement;
      await act(async () => {
        card.click();
      });
      expect(opened).toEqual(['f-tobi']);
      await act(async () => {
        pointer(card, 'pointerdown', 1, 100, 100);
        pointer(frame, 'pointerdown', 2, 200, 100);
        pointer(frame, 'pointermove', 2, 260, 100);
      });
      // While the gesture is going on, and just after the last finger lifts, a click is its tail.
      await act(async () => {
        card.click();
      });
      await act(async () => {
        pointer(card, 'pointerup', 1, 100, 100);
        pointer(frame, 'pointerup', 2, 260, 100);
      });
      now.mockReturnValue(10_100);
      await act(async () => {
        card.click();
      });
      expect(opened).toEqual(['f-tobi']);
      now.mockReturnValue(10_500);
      await act(async () => {
        card.click();
      });
      expect(opened).toEqual(['f-tobi', 'f-tobi']);
    } finally {
      now.mockRestore();
    }
  });
  it('still pans with a mouse drag', async () => {
    view = await mount(draw());
    const { frame, transform } = state(view);
    const before = transform();
    await act(async () => {
      pointer(frame, 'pointerdown', 1, 10, 10, 'mouse');
      pointer(frame, 'pointermove', 1, 60, 40, 'mouse');
      pointer(frame, 'pointerup', 1, 60, 40, 'mouse');
    });
    expect(transform()).not.toBe(before);
  });
});

describe('a focused card and its last report', () => {
  it('names the tooltip that shows the report, only while it shows', async () => {
    view = await mount(draw());
    const wren = view.container.querySelector('[data-pack-node="f-wren"]') as HTMLElement;
    expect(wren.getAttribute('aria-describedby')).toBeNull();
    await act(async () => {
      wren.focus();
    });
    const tip = view.container.querySelector('[data-pack-tip]') as HTMLElement;
    expect(tip.getAttribute('role')).toBe('tooltip');
    expect(wren.getAttribute('aria-describedby')).toBe(tip.id);
    expect(tip.id).not.toBe('');
    const other = view.container.querySelector('[data-pack-node="f-tobi"]') as HTMLElement;
    expect(other.getAttribute('aria-describedby')).toBeNull();
    await act(async () => {
      wren.blur();
    });
    expect(wren.getAttribute('aria-describedby')).toBeNull();
  });
  it('names nothing for a ferret that has not reported', async () => {
    const silent = mockupPack();
    const quiet = treeOf(membersOf({ ...silent, rows: silent.rows.map(row => ({ ...row, last: undefined })) }));
    view = await mount(
      <TreeCanvas limit={150} nodes={quiet.nodes} nowMs={PACK_NOW} onOpen={() => {}} root={quiet.root} />,
    );
    const tobi = view.container.querySelector('[data-pack-node="f-tobi"]') as HTMLElement;
    await act(async () => {
      tobi.focus();
    });
    expect(tobi.getAttribute('aria-describedby')).toBeNull();
  });
});
