import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ContextMenu,
  type ContextMenuItem,
  clampMenuPosition,
  firstEnabledIndex,
  nextEnabledIndex,
} from '../../../src/ui/context-menu.tsx';
import { interact, mount, pressKey } from '../../support/dom.ts';

const VIEWPORT = { width: 360, height: 640 };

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

const openMenu = async (options: { items?: ContextMenuItem[]; touch?: boolean } = {}) => {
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
    />,
  );

  const menu = mounted.container.querySelector('[role="menu"]') as HTMLElement;
  const rows = () => Array.from(mounted.container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  return { ...mounted, menu, rows, state, trigger };
};

describe('ContextMenu', () => {
  it('renders nothing at all when closed', async () => {
    const mounted = await mount(
      <ContextMenu open={false} anchor={{ x: 0, y: 0 }} items={[]} onClose={() => {}} ariaLabel="Empty" />,
    );

    expect(mounted.container.innerHTML).toBe('');
    await mounted.unmount();
  });

  it('draws an item’s hint as a second line under its label, and a key the row can be found by', async () => {
    const menu = await openMenu({
      items: [
        { key: 'plain', label: 'Plain', onSelect: () => {} },
        { key: 'hinted', label: 'Hinted', hint: 'Says what it does', onSelect: () => {} },
      ],
    });

    const [plain, hinted] = menu.rows();
    expect(plain?.dataset.menuKey).toBe('plain');
    expect(plain?.querySelector('[data-menu-hint]')).toBeNull();
    expect(hinted?.querySelector('[data-menu-hint]')?.textContent).toBe('Says what it does');
    await menu.unmount();
  });

  it('draws a toggle (checked set) as a menuitemcheckbox that says whether it is on, with a check while on', async () => {
    const menu = await openMenu({
      items: [
        { key: 'on', label: 'On', checked: true, onSelect: () => {} },
        { key: 'off', label: 'Off', checked: false, onSelect: () => {} },
        { key: 'plain', label: 'Plain', onSelect: () => {} },
      ],
    });
    const rows = Array.from(menu.container.querySelectorAll<HTMLElement>('[data-menu-key]'));
    expect(rows.map(row => row.getAttribute('role'))).toEqual(['menuitemcheckbox', 'menuitemcheckbox', 'menuitem']);
    expect(rows.map(row => row.getAttribute('aria-checked'))).toEqual(['true', 'false', null]);
    expect(rows.map(row => row.querySelector('[data-menu-check]') !== null)).toEqual([true, false, false]);
    await menu.unmount();
  });

  it('is a vertical menu that names itself, with one row per item', async () => {
    const menu = await openMenu();

    expect(menu.menu.getAttribute('aria-label')).toBe('Session actions');
    expect(menu.menu.getAttribute('aria-orientation')).toBe('vertical');
    expect(menu.rows().map(row => row.textContent)).toEqual(['Stop', 'Resume', 'Migrate']);
    await menu.unmount();
  });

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

  it('closes on Escape, on an outside pointer, on a reader-driven scroll, on resize and on a route change', async () => {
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

    await interact(() => window.dispatchEvent(new Event('resize')));
    expect(menu.state.closes).toBe(4);

    await interact(() => window.dispatchEvent(new Event('popstate')));
    expect(menu.state.closes).toBe(5);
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

  it('takes the 44px touch floor only on a coarse pointer', async () => {
    const fine = await openMenu();
    // The row's height is the menu role's `--menu-item-h` (34px); only a coarse pointer raises it, to the touch floor.
    expect(fine.rows()[0]?.className).toContain('kt-menu-item');
    expect(fine.rows()[0]?.className).not.toContain('--menu-item-h');
    await fine.unmount();

    const coarse = await openMenu({ touch: true });
    expect(coarse.rows()[0]?.className).toContain('[--menu-item-h:44px]');
    await coarse.unmount();
  });

  it('marks a destructive row with tone as reinforcement, never as the only signal', async () => {
    const menu = await openMenu();

    // The tone is the row class's own `[data-danger]` rule (more specific than the plain row), so there is no second ink
    // for the emitted-CSS order to pick between: the destructive tone cannot lose.
    expect(menu.rows()[2]?.hasAttribute('data-danger')).toBe(true);
    expect(menu.rows()[2]?.textContent).toBe('Migrate');
    expect(menu.rows()[0]?.hasAttribute('data-danger')).toBe(false);
    expect(menu.rows()[2]?.className).not.toContain('text-fg-soft');
    // ...and it cannot lose to HOVER either: the hover wash (0,3,0) out-ranks `[data-danger]` (0,2,0), so the tone is carried by
    // the two row-ink vars that the base, hover and one-highlight rules all read (the real cascade is the visual test's).
    const sheet = readFileSync(join(import.meta.dir, '../../../src/ui/design-system.css'), 'utf8');
    expect(sheet).toMatch(
      /\.kt-menu-item\[data-danger\] \{\s*--menu-item-fg: var\(--err\);\s*--menu-item-hover-fg: var\(--err\);/u,
    );
    expect(sheet).toContain('color: var(--menu-item-hover-fg, var(--fg));');
    await menu.unmount();
  });

  it('renders an icon and a detail beside the label when the caller supplies them', async () => {
    const menu = await openMenu({
      items: [{ key: 'a', label: 'Stop', detail: '3 selected', icon: <i data-testid="icon" />, onSelect: () => {} }],
    });

    expect(menu.rows()[0]?.querySelector('[data-testid="icon"]')).not.toBeNull();
    expect(menu.rows()[0]?.textContent).toContain('3 selected');
    await menu.unmount();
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

  it('draws a group heading the app owns above a flagged row, which is no menu item', async () => {
    const menu = await openMenu({
      items: [
        { key: 'a', label: 'Stop', onSelect: () => {} },
        {
          key: 'b',
          label: 'Open in notes',
          detail: 'notes',
          separatorBefore: true,
          heading: 'From plugins',
          onSelect: () => {},
        },
      ],
    });
    const heading = menu.menu.querySelector('[data-menu-heading]');
    expect(heading?.textContent).toBe('From plugins');
    expect(heading?.getAttribute('role')).toBe('presentation');
    expect(heading?.nextElementSibling).toBe(menu.rows()[1] as Element);
    expect(menu.rows()).toHaveLength(2);
    expect(menu.rows()[1]?.textContent).toContain('notes');
    await menu.unmount();
  });

  it('stays hidden until it has been measured, so it never flashes off-edge', async () => {
    // happy-dom reports zero offsets, so the clamp lands the menu at the anchor
    // and the visibility flips to visible in the same commit.
    const menu = await openMenu();

    expect(menu.menu.style.visibility).toBe('visible');
    expect(menu.menu.style.left).toBe('20px');
    expect(menu.menu.style.top).toBe('30px');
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
