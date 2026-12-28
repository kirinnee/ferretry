import { describe, expect, it } from 'bun:test';
import {
  ContextMenu,
  type ContextMenuItem,
  clampMenuPosition,
  firstEnabledIndex,
  nextEnabledIndex,
} from '../../../src/ui/context-menu.tsx';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import { interact, mount, pressKey } from '../../support/dom.ts';

const VIEWPORT = { width: 360, height: 640 };

/**
 * Another size of the window, put back by `rememberOwn`. A plain assignment is KEPT by happy-dom's window itself: from then on no file of this
 * process can set a viewport any more, and a phone's page is drawn wide.
 */
const stand = (key: 'innerWidth' | 'innerHeight', value: number): void => {
  Object.defineProperty(window, key, { configurable: true, value });
};

/** A pointer arriving on `target` from outside the menu. */
const hover = (target: HTMLElement): void => {
  const event = new Event('pointerover', { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, relatedTarget: document.body });
  target.dispatchEvent(event);
};

describe('clampMenuPosition', () => {
  it('opens at the anchor when the menu fits below and to the right', () => {
    expect(clampMenuPosition({ x: 40, y: 60 }, { width: 200, height: 180 }, VIEWPORT)).toEqual({ left: 40, top: 60 });
  });

  it('flips back toward the middle rather than running off the right or bottom edge', () => {
    expect(clampMenuPosition({ x: 340, y: 60 }, { width: 200, height: 180 }, VIEWPORT).left).toBe(140);
    expect(clampMenuPosition({ x: 40, y: 620 }, { width: 200, height: 180 }, VIEWPORT).top).toBe(440);
  });

  it('ends under its button when it cannot open rightwards and the button says where it ends', () => {
    const under = { x: 300, y: 60, end: 350 };
    expect(clampMenuPosition(under, { width: 200, height: 180 }, VIEWPORT).left).toBe(150);
    expect(clampMenuPosition({ ...under, x: 40, end: 90 }, { width: 200, height: 180 }, VIEWPORT).left).toBe(40);
  });

  it('clamps to the margin as the final guarantee after a flip', () => {
    // A flip from a near-left anchor would land at a negative offset; the clamp
    // is what stops it.
    expect(clampMenuPosition({ x: 4, y: 4 }, { width: 200, height: 180 }, { width: 210, height: 190 })).toEqual({
      left: 8,
      top: 8,
    });
  });

  it('pins a menu larger than the viewport to the top-left margin instead of pushing it off the top', () => {
    expect(clampMenuPosition({ x: 100, y: 100 }, { width: 500, height: 900 }, VIEWPORT)).toEqual({ left: 8, top: 8 });
  });

  it('honours a caller-supplied margin', () => {
    expect(clampMenuPosition({ x: 0, y: 0 }, { width: 200, height: 180 }, VIEWPORT, 20)).toEqual({ left: 20, top: 20 });
  });
});

const items = (...flags: readonly boolean[]): ContextMenuItem[] =>
  flags.map((disabled, index) => ({
    key: `item-${index}`,
    label: `Item ${index}`,
    onSelect: () => {},
    disabled,
  }));

describe('nextEnabledIndex', () => {
  it('stays put when there is nothing to move to', () => {
    expect(nextEnabledIndex([], 0, 1)).toBe(0);
    expect(nextEnabledIndex(items(true, true, true), 1, 1)).toBe(1);
  });

  it('steps over disabled rows in both directions', () => {
    expect(nextEnabledIndex(items(false, true, false), 0, 1)).toBe(2);
    expect(nextEnabledIndex(items(false, true, false), 2, -1)).toBe(0);
  });

  it('wraps at both ends', () => {
    expect(nextEnabledIndex(items(false, false, false), 2, 1)).toBe(0);
    expect(nextEnabledIndex(items(false, false, false), 0, -1)).toBe(2);
  });
});

describe('firstEnabledIndex', () => {
  it('finds the first row a reader can actually choose', () => {
    expect(firstEnabledIndex(items(true, true, false))).toBe(2);
  });

  it('falls back to the top when every row is disabled', () => {
    expect(firstEnabledIndex(items(true, true))).toBe(0);
  });
});

interface Harness {
  readonly chosen: string[];
  readonly closes: number;
}

const menuItems = (harness: Harness, overrides: Partial<ContextMenuItem>[] = []): ContextMenuItem[] =>
  [
    { key: 'stop', label: 'Stop', onSelect: () => harness.chosen.push('stop') },
    { key: 'resume', label: 'Resume', onSelect: () => harness.chosen.push('resume') },
    { key: 'migrate', label: 'Migrate', danger: true, onSelect: () => harness.chosen.push('migrate') },
  ].map((item, index) => ({ ...item, ...overrides[index] }));

const openMenu = async (options: { items?: ContextMenuItem[]; touch?: boolean; filterLabel?: string } = {}) => {
  const state = { chosen: [] as string[], closes: 0 };
  const harness: Harness = state as unknown as Harness;
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();

  const mounted = await mount(
    <ContextMenu
      open
      anchor={{ x: 20, y: 30 }}
      items={options.items ?? menuItems(harness)}
      onClose={() => {
        state.closes += 1;
      }}
      ariaLabel="Session actions"
      triggerRef={{ current: trigger }}
      touch={options.touch}
      filterLabel={options.filterLabel}
    />,
  );

  const menu = mounted.container.querySelector('[role="menu"]') as HTMLElement;
  const rows = () => Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  return { ...mounted, menu, rows, state, trigger };
};

describe('ContextMenu', () => {
  it('lands focus on the first enabled row and gives only it a tab stop', async () => {
    const menu = await openMenu({
      items: [
        { key: 'a', label: 'A', disabled: true, onSelect: () => {} },
        { key: 'b', label: 'B', onSelect: () => {} },
      ],
    });

    expect(document.activeElement).toBe(menu.rows()[1] as Element);
    expect(menu.rows().map(row => row.tabIndex)).toEqual([-1, 0]);
    await menu.unmount();
  });

  it('moves the roving focus with the arrow keys, Home and End', async () => {
    const menu = await openMenu();

    await interact(() => pressKey(menu.menu, 'ArrowDown'));
    expect(document.activeElement).toBe(menu.rows()[1] as Element);

    await interact(() => pressKey(menu.menu, 'End'));
    expect(document.activeElement).toBe(menu.rows()[2] as Element);

    await interact(() => pressKey(menu.menu, 'ArrowDown'));
    expect(document.activeElement).toBe(menu.rows()[0] as Element);

    await interact(() => pressKey(menu.menu, 'ArrowUp'));
    expect(document.activeElement).toBe(menu.rows()[2] as Element);

    await interact(() => pressKey(menu.menu, 'Home'));
    expect(document.activeElement).toBe(menu.rows()[0] as Element);
    await menu.unmount();
  });

  it('activates the focused row on Enter and on Space, and closes first', async () => {
    const menu = await openMenu();

    await interact(() => pressKey(menu.menu, 'Enter'));
    expect(menu.state.chosen).toEqual(['stop']);
    expect(menu.state.closes).toBe(1);

    await interact(() => pressKey(menu.menu, ' '));
    expect(menu.state.chosen).toEqual(['stop', 'stop']);
    await menu.unmount();
  });

  it('never activates a disabled row, by pointer or by key', async () => {
    const chosen: string[] = [];
    const menu = await openMenu({
      items: [{ key: 'a', label: 'A', disabled: true, onSelect: () => chosen.push('a') }],
    });

    await interact(() => menu.rows()[0]?.click());
    await interact(() => pressKey(menu.menu, 'Enter'));

    expect(chosen).toEqual([]);
    await menu.unmount();
  });

  it('activates a row on click and reports the choice after the close', async () => {
    const menu = await openMenu();

    await interact(() => menu.rows()[2]?.click());

    expect(menu.state.chosen).toEqual(['migrate']);
    expect(menu.state.closes).toBe(1);
    await menu.unmount();
  });

  it('follows the pointer with the roving focus, but not onto a disabled row', async () => {
    const menu = await openMenu({
      items: [
        { key: 'a', label: 'A', onSelect: () => {} },
        { key: 'b', label: 'B', disabled: true, onSelect: () => {} },
        { key: 'c', label: 'C', onSelect: () => {} },
      ],
    });

    // React synthesises pointerenter from a pointerover whose relatedTarget is
    // outside the row, so that is what a real hover looks like to the handler.
    await interact(() => hover(menu.rows()[2] as HTMLElement));
    expect(document.activeElement).toBe(menu.rows()[2] as Element);

    await interact(() => hover(menu.rows()[1] as HTMLElement));
    expect(document.activeElement).toBe(menu.rows()[2] as Element);
    await menu.unmount();
  });

  it('closes on Escape, on an outside pointer, on a reader-driven scroll, on a change of width and on a route change', async () => {
    const menu = await openMenu();

    await interact(() => pressKey(document, 'Escape'));
    expect(menu.state.closes).toBe(1);

    const backdrop = menu.container.querySelector('button[aria-label="Close menu"]') as HTMLElement;
    await interact(() => backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(menu.state.closes).toBe(2);

    // A scroll the reader started (a wheel just before it) moved the anchor away.
    await interact(() => window.dispatchEvent(new Event('wheel')));
    await interact(() => window.dispatchEvent(new Event('scroll')));
    expect(menu.state.closes).toBe(3);

    // Another WIDTH (the device turned) closes it; a plain resize of the same size does not.
    await interact(() => window.dispatchEvent(new Event('resize')));
    expect(menu.state.closes).toBe(3);
    const putWidthBack = rememberOwn(window, 'innerWidth');
    stand('innerWidth', window.innerWidth + 100);
    await interact(() => window.dispatchEvent(new Event('resize')));
    putWidthBack();
    expect(menu.state.closes).toBe(4);

    await interact(() => window.dispatchEvent(new Event('popstate')));
    expect(menu.state.closes).toBe(5);
    await menu.unmount();
  });

  describe('above everything (the top layer)', () => {
    /** The browser's own layer is not in this DOM: stand in for it, and count what asked for it. */
    const withTopLayer = async (
      run: (shown: HTMLElement[], layer: Set<HTMLElement>) => Promise<void>,
      refuse = false,
    ): Promise<void> => {
      const shown: HTMLElement[] = [];
      const layer = new Set<HTMLElement>();
      const putShowBack = rememberOwn(HTMLElement.prototype, 'showPopover');
      const putMatchesBack = rememberOwn(Element.prototype, 'matches');
      const matchesBefore = Element.prototype.matches;
      Object.defineProperty(HTMLElement.prototype, 'showPopover', {
        configurable: true,
        writable: true,
        value(this: HTMLElement) {
          if (refuse) throw new Error('InvalidStateError');
          shown.push(this);
          layer.add(this);
        },
      });
      Object.defineProperty(Element.prototype, 'matches', {
        configurable: true,
        writable: true,
        value(this: Element, selector: string) {
          return selector === ':popover-open' ? layer.has(this as HTMLElement) : matchesBefore.call(this, selector);
        },
      });
      try {
        await run(shown, layer);
      } finally {
        putMatchesBack();
        putShowBack();
      }
    };

    it('puts the menu and its outside-tap surface into ONE manual layer, shown the moment it opens', async () => {
      await withTopLayer(async shown => {
        const menu = await openMenu();
        const layer = menu.menu.parentElement as HTMLElement;
        expect(layer.getAttribute('popover')).toBe('manual');
        expect(shown).toEqual([layer]);
        // The press surface and the rows lie in that one layer: a tap anywhere else closes, a row is a row.
        expect(layer.querySelector('button[aria-label="Close menu"]')).not.toBeNull();
        expect(layer.contains(menu.rows()[0] as Element)).toBe(true);
        // The layer is only a holder: it takes no press of its own and has no box of the browser's.
        expect(layer.style.pointerEvents).toBe('none');
        expect(layer.style.margin).toBe('0px');
        await menu.unmount();
      });
    });

    it('puts the layer back when the browser took it out while the menu is open, and leaves a shown one alone', async () => {
      await withTopLayer(async (shown, layer) => {
        const menu = await openMenu();
        const holder = menu.menu.parentElement as HTMLElement;
        expect(shown.length).toBe(1);
        // A render with the layer shown: no second request.
        await interact(() => window.dispatchEvent(new Event('resize')));
        expect(shown.length).toBe(1);
        // React moved the row, the browser dropped the layer: the next render shows it again.
        layer.delete(holder);
        await interact(() => window.dispatchEvent(new Event('resize')));
        expect(layer.has(holder)).toBe(true);
        expect(shown.length).toBe(2);
        await menu.unmount();
      });
    });

    it('draws the menu in the page, with no popover mark, when the browser refuses to show the layer', async () => {
      await withTopLayer(async () => {
        const menu = await openMenu();
        const holder = menu.menu.parentElement as HTMLElement;
        expect(holder.hasAttribute('popover')).toBe(false);
        expect(menu.rows().length).toBe(3);
        await menu.unmount();
      }, true);
    });

    it("keeps the layer inside the page where it was opened, so its theme and its swatch are the page's", async () => {
      await withTopLayer(async () => {
        const menu = await openMenu();
        expect(menu.container.contains(menu.menu)).toBe(true);
        await menu.unmount();
      });
    });

    it('is drawn as it always was where the browser has no top layer', async () => {
      const putShowBack = rememberOwn(HTMLElement.prototype, 'showPopover');
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
      try {
        const menu = await openMenu();
        const layer = menu.menu.parentElement as HTMLElement;
        expect(layer.hasAttribute('popover')).toBe(false);
        expect(layer.className).toBe('contents');
        expect(menu.rows().length).toBe(3);
        await menu.unmount();
      } finally {
        putShowBack();
      }
    });

    it('still closes on Escape and gives the focus back, and on a tap outside, with the layer', async () => {
      await withTopLayer(async () => {
        const menu = await openMenu();
        await interact(() => pressKey(document.body, 'Escape'));
        expect(menu.state.closes).toBe(1);
        await menu.unmount();
      });
    });
  });

  describe('on a phone with a keyboard', () => {
    it('never takes the focus into its filter field by itself on a touch screen, so no keyboard comes up', async () => {
      const menu = await openMenu({ touch: true, filterLabel: 'Filter' });
      expect(document.activeElement?.tagName).not.toBe('INPUT');
      await menu.unmount();
    });

    it('still focuses the field of a mouse menu, as before', async () => {
      const menu = await openMenu({ touch: false, filterLabel: 'Filter' });
      expect(document.activeElement?.tagName).toBe('INPUT');
      await menu.unmount();
    });

    it('stays open when the window gets shorter (the keyboard) and is placed anew; only another width closes it', async () => {
      const menu = await openMenu({ touch: true, filterLabel: 'Filter' });
      const putHeightBack = rememberOwn(window, 'innerHeight');
      stand('innerHeight', window.innerHeight - 300);
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(menu.state.closes).toBe(0);
      expect(menu.container.querySelector('[role="menu"]')).not.toBeNull();
      putHeightBack();
      await interact(() => window.dispatchEvent(new Event('resize')));
      expect(menu.state.closes).toBe(0);
      const putWidthBack = rememberOwn(window, 'innerWidth');
      stand('innerWidth', window.innerWidth + 100);
      await interact(() => window.dispatchEvent(new Event('resize')));
      putWidthBack();
      expect(menu.state.closes).toBe(1);
      await menu.unmount();
    });

    it('keeps the focus in the field once the person has tapped it', async () => {
      const menu = await openMenu({ touch: true, filterLabel: 'Filter' });
      const field = menu.container.querySelector('input') as HTMLInputElement;
      await interact(async () => field.focus());
      await interact(() => field.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
      expect(document.activeElement).toBe(field);
      await menu.unmount();
    });
  });

  it('uses the Escape it closes on, so the browser sends no close request of its own to the list under the menu', async () => {
    const menu = await openMenu();
    const pressed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

    await interact(() => document.dispatchEvent(pressed));

    expect(menu.state.closes).toBe(1);
    expect(pressed.defaultPrevented).toBe(true);
    await menu.unmount();
  });

  describe('scrolling', () => {
    const rectAt = (left: number, top: number) => () =>
      ({ left, top, right: left, bottom: top, width: 0, height: 0, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

    const openInScroller = async () => {
      const scroller = document.createElement('div');
      const trigger = document.createElement('button');
      scroller.appendChild(trigger);
      document.body.appendChild(scroller);
      let rect = { left: 20, top: 30 };
      trigger.getBoundingClientRect = () => rectAt(rect.left, rect.top)();
      const state = { closes: 0 };
      const mounted = await mount(
        <ContextMenu
          open
          anchor={{ x: 20, y: 30 }}
          items={[{ key: 'a', label: 'A', onSelect: () => {} }]}
          onClose={() => {
            state.closes += 1;
          }}
          ariaLabel="Actions"
          triggerRef={{ current: trigger }}
        />,
      );
      const menu = mounted.container.querySelector('[role="menu"]') as HTMLElement;
      const moveTrigger = (top: number) => {
        rect = { ...rect, top };
      };
      const cleanup = async () => {
        await mounted.unmount();
        scroller.remove();
      };
      return { scroller, trigger, menu, state, moveTrigger, cleanup };
    };

    it('stays open when an element that does not hold the trigger scrolls', async () => {
      const view = await openInScroller();
      const unrelated = document.createElement('div');
      document.body.appendChild(unrelated);

      await interact(() => unrelated.dispatchEvent(new Event('scroll')));

      expect(view.state.closes).toBe(0);
      expect(view.menu.style.top).toBe('30px');
      unrelated.remove();
      await view.cleanup();
    });

    it('stays open and moves by the trigger delta when its own container scrolls with no reader input', async () => {
      const view = await openInScroller();

      view.moveTrigger(10);
      await interact(() => view.scroller.dispatchEvent(new Event('scroll')));

      expect(view.state.closes).toBe(0);
      expect(view.menu.style.top).toBe('10px');
      expect(view.menu.style.left).toBe('20px');
      await view.cleanup();
    });

    it('keeps the menu and scrim at the viewport point while a transformed ancestor keeps moving after the clamp (#B152)', async () => {
      // The containing block travels with the scroll; the menu is already clamped to the top margin, so its placed
      // point stops changing while the ancestor keeps moving: the measured frame must follow it anyway.
      let ancestorTop = 0;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        const left = Number.parseFloat(this.style.left) || 0;
        const top = (Number.parseFloat(this.style.top) || 0) + ancestorTop;
        return {
          left,
          top,
          right: left + 196,
          bottom: top + 54,
          width: 196,
          height: 54,
          x: left,
          y: top,
          toJSON: () => ({}),
        };
      };
      try {
        const view = await openInScroller();
        const scrim = document.querySelector<HTMLElement>('button[aria-label="Close menu"]') as HTMLElement;
        const scrollBy = async (triggerTop: number, parentTop: number) => {
          view.moveTrigger(triggerTop);
          ancestorTop = parentTop;
          await interact(() => view.scroller.dispatchEvent(new Event('scroll')));
        };

        await scrollBy(-10, -40);
        await scrollBy(-30, -60);

        expect(view.state.closes).toBe(0);
        // Clamped to the 8px margin both times, so the placed point did not change on the second move.
        expect(view.menu.getBoundingClientRect().top).toBe(8);
        expect(scrim.getBoundingClientRect().top).toBe(0);
        expect(scrim.style.top).toBe('60px');
        await view.cleanup();
      } finally {
        // happy-dom defines it on Element.prototype only: assigning the inherited original back would leave an own property here that shadows every later file's Element.prototype stub in the shared process.
        Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
      }
    });

    it('closes when its container scrolls just after a wheel from the reader', async () => {
      const view = await openInScroller();

      await interact(() => window.dispatchEvent(new Event('wheel')));
      view.moveTrigger(10);
      await interact(() => view.scroller.dispatchEvent(new Event('scroll')));

      expect(view.state.closes).toBe(1);
      await view.cleanup();
    });

    it('closes on a programmatic scroll once the trigger has left the document', async () => {
      const view = await openInScroller();

      view.trigger.remove();
      await interact(() => window.dispatchEvent(new Event('scroll')));

      expect(view.state.closes).toBe(1);
      await view.cleanup();
    });
  });

  it('closes rather than trapping Tab', async () => {
    const menu = await openMenu();

    await interact(() => pressKey(menu.menu, 'Tab'));

    expect(menu.state.closes).toBe(1);
    await menu.unmount();
  });

  it('ignores keys it does not own', async () => {
    const menu = await openMenu();

    await interact(() => pressKey(menu.menu, 'a'));

    expect(menu.state.closes).toBe(0);
    expect(menu.state.chosen).toEqual([]);
    await menu.unmount();
  });

  it('swallows the native menu on the dismiss surface rather than stacking two menus', async () => {
    const menu = await openMenu();
    const backdrop = menu.container.querySelector('button[aria-label="Close menu"]') as HTMLElement;
    const event = new Event('contextmenu', { bubbles: true, cancelable: true });

    await interact(() => backdrop.dispatchEvent(event));

    expect(event.defaultPrevented).toBe(true);
    expect(menu.state.closes).toBe(1);
    await menu.unmount();
  });

  it('returns focus to the trigger on a keyboard dismiss, and leaves it alone otherwise', async () => {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    const anchor = { x: 10, y: 10 };
    const props = (open: boolean) => (
      <ContextMenu
        open={open}
        anchor={anchor}
        items={[{ key: 'a', label: 'A', onSelect: () => {} }]}
        onClose={() => {}}
        ariaLabel="Actions"
        triggerRef={{ current: trigger }}
      />
    );

    const mounted = await mount(props(true));
    const menu = mounted.container.querySelector('[role="menu"]') as HTMLElement;
    await interact(() => pressKey(menu, 'Tab'));
    await mounted.render(props(false));
    expect(document.activeElement).toBe(trigger);

    // A pointer activation hands focus onward instead, so the close must not
    // yank it back to the trigger.
    trigger.blur();
    await mounted.render(props(true));
    const row = mounted.container.querySelector('[role="menuitem"]') as HTMLElement;
    await interact(() => row.click());
    await mounted.render(props(false));
    expect(document.activeElement).not.toBe(trigger);

    await mounted.unmount();
    trigger.remove();
  });

  it('draws a divider above a flagged row that the arrow keys step over', async () => {
    const menu = await openMenu({
      items: [
        { key: 'a', label: 'studio', onSelect: () => {} },
        { key: 'b', label: 'Pair a phone with studio…', separatorBefore: true, onSelect: () => {} },
        { key: 'c', label: 'Add a machine…', onSelect: () => {} },
      ],
    });

    const separators = [...menu.menu.querySelectorAll('[data-menu-separator]')];
    expect(separators).toHaveLength(1);
    // An `hr` is a separator to assistive technology, never one of the menu's items.
    expect(separators[0]?.tagName).toBe('HR');
    expect(separators[0]?.nextElementSibling).toBe(menu.rows()[1] as Element);
    expect(menu.rows()).toHaveLength(3);
    await interact(() => pressKey(menu.menu, 'ArrowDown'));
    expect(document.activeElement).toBe(menu.rows()[1] as Element);
    await menu.unmount();
  });

  it('opens at the viewport point even inside a transformed ancestor that offsets fixed boxes (#B152)', async () => {
    // The Inbox swipe-deck card is `will-change: transform`: a fixed box inside it lands where the CARD is, so the
    // same left/top draw 378px right and 96px down of the click. Simulate that containing block.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const left = (Number.parseFloat(this.style.left) || 0) + 378;
      const top = (Number.parseFloat(this.style.top) || 0) + 96;
      return {
        left,
        top,
        right: left + 196,
        bottom: top + 54,
        width: 196,
        height: 54,
        x: left,
        y: top,
        toJSON: () => ({}),
      };
    };
    try {
      const menu = await openMenu();
      // It was asked to open at (20, 30): shifted back by the card's offset, it paints there.
      expect(menu.menu.style.left).toBe('-358px');
      expect(menu.menu.style.top).toBe('-66px');
      expect(menu.menu.getBoundingClientRect().left).toBe(20);
      // The outside-press surface still covers the whole viewport, not just the card.
      const scrim = menu.container.querySelector<HTMLElement>('button[aria-label="Close menu"]') as HTMLElement;
      expect(scrim.style.left).toBe('-378px');
      expect(scrim.style.top).toBe('-96px');
      await menu.unmount();
    } finally {
      // happy-dom defines it on Element.prototype only: assigning the inherited original back would leave an own property here that shadows every later file's Element.prototype stub in the shared process.
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect');
    }
  });
});
